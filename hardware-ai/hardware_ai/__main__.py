"""Acquisition, validation, import and explicit product mapping commands."""
import argparse
import json
from pathlib import Path
import sys

from sqlalchemy.exc import SQLAlchemyError

from .dataset import DATA, MANIFEST, DatasetError, acquire, verify
from .store import Store, database_engine
from .embeddings import CpuEncoder, generate_embeddings
from .evaluate import evaluate


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("acquire").add_argument("output", type=Path)
    for name in ("validate", "import"):
        command = sub.add_parser(name)
        command.add_argument("--snapshot", type=Path, default=DATA / MANIFEST["filename"])
    mapping = sub.add_parser("map-product")
    mapping.add_argument("product_id", type=int)
    mapping.add_argument("external_id")
    sub.add_parser("embed")
    sub.add_parser("evaluate").add_argument("--split", choices=("dev", "held_out"), default="held_out")
    args = parser.parse_args()
    try:
        if args.command == "acquire":
            output = acquire(args.output)
        elif args.command in {"validate", "import"}:
            doc, rows, output = verify(args.snapshot.read_bytes())
            if args.command == "import":
                engine = database_engine()
                try:
                    imported = Store(engine).import_release(doc, rows, output)
                finally:
                    engine.dispose()
                output = {**output, "status": "imported" if imported else "already_imported"}
        elif args.command in {"embed", "evaluate"}:
            engine = database_engine()
            try:
                output = generate_embeddings(engine, CpuEncoder()) if args.command == "embed" else evaluate(engine, args.split)
            finally:
                engine.dispose()
        else:
            engine = database_engine()
            try:
                created = Store(engine).map_product(args.product_id, args.external_id)
            finally:
                engine.dispose()
            output = {"status": "mapped" if created else "already_mapped"}
    except (DatasetError, ValueError, OSError) as exc:
        print(f"Hardware operation failed: {exc}", file=sys.stderr)
        return 1
    except SQLAlchemyError:
        print("Hardware database operation failed. Check the connection, grants and Laravel migration status.",
              file=sys.stderr)
        return 1
    print(json.dumps(output, indent=2, sort_keys=True, allow_nan=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

