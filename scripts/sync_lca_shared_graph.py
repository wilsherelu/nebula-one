"""Sync the actual Nebula LCA graph primitives from an exact Git revision."""

import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess


FILES = ("EditableGraphSurface.tsx", "ExchangeEdgeView.tsx", "GraphPortRow.tsx")
UPSTREAM_PATH = "nebula-lca-web/src/components/SharedGraph"
VENDOR = Path(__file__).resolve().parents[1] / "web/src/vendor/nebula-lca-graph"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("lca_checkout", type=Path)
    parser.add_argument("commit")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9a-f]{40}", args.commit):
        parser.error("commit must be a full lowercase Git SHA")
    git = ["git", "-C", str(args.lca_checkout)]
    sources = {
        name: subprocess.check_output([*git, "show", f"{args.commit}:{UPSTREAM_PATH}/{name}"])
        for name in FILES
    }
    manifest = {
        "upstream": "https://github.com/wilsherelu/nebula-lca",
        "commit": args.commit,
        "path": UPSTREAM_PATH,
        "files": {name: hashlib.sha256(body).hexdigest() for name, body in sources.items()},
    }
    sources["manifest.json"] = (json.dumps(manifest, indent=2) + "\n").encode("utf-8")
    if args.check:
        for name, data in sources.items():
            target = VENDOR / name
            if not target.is_file() or target.read_bytes() != data:
                parser.exit(1, f"Shared graph snapshot differs: {name}\n")
        return
    VENDOR.mkdir(parents=True, exist_ok=True)
    for name, data in sources.items():
        (VENDOR / name).write_bytes(data)


if __name__ == "__main__":
    main()
