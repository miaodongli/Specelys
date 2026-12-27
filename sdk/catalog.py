#!/usr/bin/env python3
"""Build an external, local SPS catalog from an explicit list of trusted archives."""
import argparse
import hashlib
import json
from pathlib import Path
import tarfile
import tempfile


def entry(path):
    with tarfile.open(path, "r:gz") as archive:
        member = archive.getmember("sps.json")
        if not member.isfile() or member.size > 512 * 1024:
            raise ValueError("invalid manifest")
        data = json.load(archive.extractfile(member))
        if path.name != f"{data['id']}-{data['version']}.tar.gz":
            raise ValueError("package filename/version mismatch")
        for key in ("gui", "worker"):
            if not archive.getmember(data[key]).isfile():
                raise ValueError(f"missing {key}")
    with path.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    return {k:data[k] for k in ("id","name","description","version","author") if k in data} | {
        "sha256":digest, "size":path.stat().st_size
    }


if __name__ == "__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("packages",nargs="+",type=Path)
    p.add_argument("--output",type=Path,required=True)
    args=p.parse_args()
    if any(path.resolve().parent!=args.output.resolve().parent for path in args.packages):
        p.error("Place all package files next to the catalog.")
    rows=[entry(path) for path in args.packages]
    if len({item["id"] for item in rows})!=len(rows):
        p.error("Provide a single release per id.")
    with tempfile.NamedTemporaryFile(dir=args.output.parent,mode="w",encoding="utf-8",delete=False) as tmp:
        json.dump(rows,tmp,ensure_ascii=False,indent=2)
        tmp.write("\n")
    Path(tmp.name).replace(args.output)
