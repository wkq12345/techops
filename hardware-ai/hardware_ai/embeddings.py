"""Stable catalogue search text and CPU embedding generation."""
import hashlib
import logging
import math
import os
from threading import Lock
from time import perf_counter

from sqlalchemy import text

MODEL_ID = "sentence-transformers/all-MiniLM-L6-v2"
MODEL_REVISION = "1110a243fdf4706b3f48f1d95db1a4f5529b4d41"
DIMENSIONS = 384
FIELDS = {
    "cores": "cores", "threads": "threads", "boost_ghz": "boost GHz", "tdp_w": "CPU watts",
    "socket": "socket", "ram_type": "memory type", "supported_chipsets": "supported chipsets",
    "vram_gb": "VRAM GB", "tgp_w": "GPU watts", "length_mm": "GPU length mm",
    "pcie": "PCIe interface", "chipset": "chipset", "form_factor": "form factor", "ram_slots": "RAM slots",
    "ram_max_gb": "maximum RAM GB", "m2_slots": "M.2 slots", "pcie_gen": "PCIe generation",
    "capacity_gb": "capacity GB", "kit": "memory kit", "speed_mtps": "memory speed MT/s",
    "cas_latency": "CAS latency", "interface": "interface", "read_mb_per_second": "read MB/s",
    "write_mb_per_second": "write MB/s", "rated_endurance_tbw": "rated endurance TBW",
    "wattage_w": "PSU watts", "efficiency": "efficiency", "modular": "modularity",
    "pcie_5_connectors": "PCIe 5 connectors", "supports_form_factors": "supported form factors",
    "max_gpu_length_mm": "maximum GPU length mm", "max_cpu_cooler_mm": "maximum CPU cooler height mm",
}
CATEGORY_LABELS = {
    "cpu": "CPU processor", "gpu": "GPU graphics card", "motherboard": "motherboard",
    "ram": "RAM memory", "storage": "storage drive", "psu": "PSU power supply", "case": "PC case",
}


def search_text(row) -> str:
    specs = row["specifications"]
    fields = [row["model"], row["vendor"], CATEGORY_LABELS[row["category"]]]
    for key, label in FIELDS.items():
        value = specs.get(key)
        if value is not None and value != []:
            if isinstance(value, list):
                value = ", ".join(value)
            fields.append(f"{label} {value}")
    return ". ".join(fields)


def checksum(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def peak_rss_mib() -> float | None:
    try:
        import resource
        return round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024, 1)
    except ImportError:
        return None


class CpuEncoder:
    def __init__(self):
        self.model = None
        self.load_seconds = None
        self.lock = Lock()

    def load(self):
        with self.lock:
            if self.model is None:
                import torch
                from sentence_transformers import SentenceTransformer
                start = perf_counter()
                torch.set_num_threads(2)
                model = SentenceTransformer(
                    MODEL_ID, revision=MODEL_REVISION, device="cpu", trust_remote_code=False,
                    local_files_only=os.environ.get("HF_HUB_OFFLINE") == "1",
                    model_kwargs={"use_safetensors": True},
                )
                if model.get_sentence_embedding_dimension() != DIMENSIONS:
                    raise RuntimeError("Unexpected embedding dimension.")
                self.model = model
                self.load_seconds = round(perf_counter() - start, 3)
                logging.getLogger(__name__).info("Encoder loaded in %.3fs; peak RSS %s MiB.",
                                                self.load_seconds, peak_rss_mib())
            return self.model

    def encode(self, documents: list[str]) -> list[list[float]]:
        return self.load().encode(documents, normalize_embeddings=True, show_progress_bar=False).tolist()


def vector_literal(vector) -> str:
    if len(vector) != DIMENSIONS or any(not math.isfinite(value) for value in vector) or not any(vector):
        raise ValueError("Expected a finite nonzero 384-dimensional vector.")
    return "[" + ",".join(str(float(value)) for value in vector) + "]"


def generate_embeddings(engine, encoder, batch_size=32) -> dict:
    if batch_size < 1:
        raise ValueError("Batch size must be positive.")
    start = perf_counter()
    generated, skipped = 0, 0
    with engine.begin() as connection:
        connection.execute(text("SELECT pg_advisory_xact_lock(70470384)"))
        rows = connection.execute(text("""
            SELECT c.id, c.model, c.vendor, c.category, c.specifications,
                   e.content_checksum, e.model_id, e.model_revision
            FROM hardware_catalogue c
            LEFT JOIN hardware_embeddings e ON e.hardware_catalogue_id = c.id
            ORDER BY c.id
        """)).mappings().all()
        pending = []
        for row in rows:
            content = search_text(row)
            digest = checksum(content)
            if (row["content_checksum"], row["model_id"], row["model_revision"]) == (digest, MODEL_ID, MODEL_REVISION):
                skipped += 1
            else:
                pending.append({"id": row["id"], "content": content, "digest": digest})
        for offset in range(0, len(pending), batch_size):
            batch = pending[offset:offset + batch_size]
            try:
                vectors = encoder.encode([row["content"] for row in batch])
                values = [
                    {**row, "vector": vector_literal(vector), "model": MODEL_ID, "revision": MODEL_REVISION}
                    for row, vector in zip(batch, vectors, strict=True)
                ]
            except Exception as exc:
                ids = [row["id"] for row in batch]
                raise ValueError(f"Embedding batch failed for catalogue IDs {ids}. All writes rolled back.") from exc
            connection.execute(text("""
                INSERT INTO hardware_embeddings
                  (hardware_catalogue_id, embedding, model_id, model_revision, content_checksum, search_text)
                VALUES (:id, CAST(:vector AS vector), :model, :revision, :digest, :content)
                ON CONFLICT (hardware_catalogue_id) DO UPDATE
                SET embedding = EXCLUDED.embedding, model_id = EXCLUDED.model_id,
                    model_revision = EXCLUDED.model_revision, content_checksum = EXCLUDED.content_checksum,
                    search_text = EXCLUDED.search_text, generated_at = CURRENT_TIMESTAMP
            """), values)
            generated += len(batch)
    return {"eligible": len(rows), "generated": generated, "skipped": skipped,
            "model_id": MODEL_ID, "model_revision": MODEL_REVISION,
            "load_seconds": getattr(encoder, "load_seconds", None),
            "elapsed_seconds": round(perf_counter() - start, 3), "peak_rss_mib": peak_rss_mib()}

