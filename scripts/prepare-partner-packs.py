"""Rebuild the pinned read-only skill packs. Run manually with Python 3.10+."""
from concurrent.futures import ThreadPoolExecutor
from gzip import GzipFile
import hashlib
from io import BytesIO
import json
from pathlib import Path
import re
import tarfile
from urllib.request import urlopen


ROOT = Path(__file__).resolve().parents[1] / "apps/desktop/src-tauri/resources/partner-packs"
CATALOG = ROOT / "catalog.json"
EXTRA = {
    "garry": r"NOTICE\.md|licenses/.*|VERSION|bin/gstack-skill-load|docs/(first-use-check|pregate|ship-policy|unattended)\.md",
    "pawel": r"pm-[\w-]+/commands/.*\.md",
}


def download(url: str) -> bytes:
    with urlopen(url, timeout=60) as response:
        return response.read()


def build_pack(key: str, source: dict) -> bytes:
    repo, commit = source["repo"], source["commit"]
    tree = json.loads(download(f"https://api.github.com/repos/{repo}/git/trees/{commit}?recursive=1"))
    if tree["truncated"]:
        raise ValueError(f"Truncated tree for {repo}")

    # Each catalog entry opts into a complete directory including references and scripts.
    roots = tuple(path.removesuffix("SKILL.md") for path in source["skills"].values())
    selected = {
        entry["path"]: entry for entry in tree["tree"]
        if entry["type"] == "blob" and (
            entry["path"] in ("LICENSE", "README.md") or entry["path"].startswith(roots)
            or re.fullmatch(EXTRA.get(key, ""), entry["path"])
        )
    }
    for path in ["LICENSE", *source["skills"].values()]:
        if path not in selected:
            raise ValueError(f"Missing {repo}/{path}")

    def blob(path: str) -> bytes:
        entry = selected[path]
        if (entry["mode"] not in ("100644", "100755") or entry["size"] > 512 * 1024
                or not all(re.fullmatch(r"[\w-][\w.-]*", p, re.ASCII) for p in path.split("/"))):
            raise ValueError(f"Not an ordinary resource: {path}")
        data = download(f"https://raw.githubusercontent.com/{repo}/{commit}/{path}")
        digest = hashlib.sha1(f"blob {len(data)}\0".encode() + data).hexdigest()
        if digest != entry["sha"] or b"\0" in data:
            raise ValueError(f"Invalid blob for {path}")
        data.decode("utf8")
        return data

    buf = BytesIO()
    paths = sorted(selected)
    with ThreadPoolExecutor(max_workers=8) as pool, GzipFile(fileobj=buf, mode="wb", mtime=0, compresslevel=9) as stream:
        with tarfile.open(fileobj=stream, mode="w", format=tarfile.USTAR_FORMAT) as archive:
            for path, data in zip(paths, pool.map(blob, paths)):
                info = tarfile.TarInfo(path)
                info.size = len(data)
                info.mode = 0o444
                archive.addfile(info, BytesIO(data))
    return buf.getvalue()


def main() -> None:
    catalog = json.loads(CATALOG.read_text(encoding="utf8"))
    archives = {key: build_pack(key, src) for key, src in catalog.items()}
    for key, data in archives.items():
        (ROOT / f"{key}.tar.gz").write_bytes(data)
        catalog[key]["sha256"] = hashlib.sha256(data).hexdigest()
    CATALOG.write_text(json.dumps(catalog, indent=2) + "\n", encoding="utf8", newline="\n")


if __name__ == "__main__":
    main()
