import json
import os
import tomllib
from pathlib import Path

tag = os.environ["GITHUB_REF_NAME"]
for filename in ("package.json", "src-tauri/tauri.conf.json", "src-tauri/Cargo.toml"):
    text = Path(filename).read_text(encoding="utf-8")
    version = (tomllib.loads(text)["package"] if filename.endswith(".toml") else json.loads(text))["version"]
    if tag != f"v{version}":
        raise SystemExit(f"{filename} declares {version}, but the release tag is {tag}")
