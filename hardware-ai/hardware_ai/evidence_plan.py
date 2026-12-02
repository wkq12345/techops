"""Bounded, deterministic evidence coverage for clear technical topics."""
import re

TOPICS = {
    "socket": re.compile(r"\b(?:sockets?|AM[345]|LGA\s?\d{4})\b", re.I),
    "memory": re.compile(r"\b(?:RAM|memory|DDR[345]|DIMMs?)\b", re.I),
    "storage": re.compile(r"\b(?:M\.?2|NVMe|SSDs?|storage)\b", re.I),
    "power": re.compile(r"\b(?:PSU|power suppl(?:y|ies)|wattage|\d+\s*W)\b", re.I),
    "threads": re.compile(r"\bthreads?\b", re.I),
    "firmware": re.compile(r"\b(?:BIOS|firmware|UEFI)\b", re.I),
}

FACET_TERMS = {
    "socket": "socket supported CPU processor",
    "memory": "memory RAM DDR DIMM capacity",
    "storage": "storage NVMe M.2 slots SSD",
    "power": "power supply PSU wattage",
    "threads": "processor thread count",
    "firmware": "BIOS firmware UEFI versions",
}

FACET_PATTERN = re.compile(r"\b(?:and|as well as)\b|[,;?]", re.I)
FIT_PATTERN = re.compile(r"\b(?:support|compatible|work with|fit)\b", re.I)
COMPONENT_PATTERN = re.compile(r"\b(?:motherboard|mainboard|selected build|configuration|components?)\b", re.I)


def topics(value):
    return {name for name, pattern in TOPICS.items() if pattern.search(value)}


def facets(question):
    if not FACET_PATTERN.search(question.rstrip("?")):
        return []
    found = topics(question)
    return [name for name in TOPICS if name in found][:2] if len(found) >= 2 else []


def conflicting_socket_evidence(question, evidence):
    if not re.search(r"\b(?:what|which)\s+socket\b", question, re.I):
        return False
    observed = {}
    expression = re.compile(r"\b(?:uses|requires|socket(?: type)?[ :]+)\s*(?:socket\s+)?(AM[345]|LGA\s?\d{4})\b", re.I)
    for item in evidence:
        ids = {part.get("id") for part in item.related_hardware}
        matches = {value.replace(" ", "").upper() for value in expression.findall(item.content)}
        if len(ids) == 1 and len(matches) == 1:
            observed.setdefault(next(iter(ids)), set()).update(matches)
    return any(len(values) > 1 for key, values in observed.items() if key is not None)


def mandatory_compatibility(question):
    return bool(FIT_PATTERN.search(question) and COMPONENT_PATTERN.search(question)
                and (len(topics(question)) >= 2 or re.search(r"\b(?:compatible|fit|work with)\b", question, re.I)))


def retrieve_for_answer(request, retrieve):
    ranked = retrieve(request)
    planned = facets(request.question) if request.hardware_id is not None and request.mode == "hybrid" else []
    if not planned or request.limit < 3:
        return ranked
    # Keep one original match and reserve one slot for each independent facet.
    selected = {}
    for item in ranked[:1]:
        selected[item.id] = item
    for topic in planned:
        clause = request.model_copy(update={"question": FACET_TERMS[topic], "mode": "keyword", "limit": 3})
        matches = retrieve(clause)
        candidate = next((item for item in matches if item.id not in selected
                          and topic in topics(item.heading + " " + item.content)), None)
        if candidate:
            selected[candidate.id] = candidate
    for item in ranked:
        selected.setdefault(item.id, item)
    return list(selected.values())[:request.limit]
