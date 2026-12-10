"""Download the pinned VoxCPM2 weights and verify them. Runs in the engine's own environment.

Usage: python prepare_model.py <model directory>

Each file is fetched over HTTPS into <name>.part. After an interruption the next run continues the same
.part file with a Range request, so a slow or unstable connection never starts 2.3 GB from zero.
A file takes its final name only after its size (and SHA-256 for the weights) match the pinned revision.
"""
import hashlib
import http.client
import os
import shutil
import ssl
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

from model_config import MODEL_REPO, MODEL_REVISION, MODEL_SHA256, MODEL_SIZES

URL = "https://huggingface.co/{repo}/resolve/{revision}/{name}"
VERIFIED = ".verified-" + MODEL_REVISION
CHUNK = 1024 * 1024
ATTEMPTS = 4


def tls_context():
    cafile = os.environ.get("SSL_CERT_FILE")
    if not cafile:
        try:
            import certifi

            cafile = certifi.where()
        except ImportError:
            cafile = None
    return ssl.create_default_context(cafile=cafile)


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(8 * CHUNK):
            digest.update(chunk)
    return digest.hexdigest()


def fetch(name, size, part, tls):
    """Append the missing bytes to the .part file; repeat a few times on a dropped connection."""
    for attempt in range(1, ATTEMPTS + 1):
        done = part.stat().st_size if part.exists() else 0
        if done > size:
            part.unlink()
            done = 0
        if done == size:
            return
        headers = {"User-Agent": "vds-shorts-factory"}
        if done:
            headers["Range"] = f"bytes={done}-"
        request = urllib.request.Request(URL.format(repo=MODEL_REPO, revision=MODEL_REVISION, name=name), headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=120, context=tls) as response:
                resumed = done and response.status == 206
                with part.open("ab" if resumed else "wb") as stream:
                    while chunk := response.read(CHUNK):
                        stream.write(chunk)
        except (OSError, http.client.HTTPException) as error:  # URLError, timeouts, resets, IncompleteRead
            if isinstance(error, urllib.error.HTTPError) and error.code not in (408, 429, 500, 502, 503, 504):
                raise
            if attempt == ATTEMPTS:
                raise
            print(f"{name}: {error}; retrying", flush=True)
            time.sleep(5 * attempt)


def main(directory):
    directory.mkdir(parents=True, exist_ok=True)
    # Partial files of an earlier Hugging Face client cannot be resumed; they only take space.
    shutil.rmtree(directory / ".cache", ignore_errors=True)
    tls = tls_context()
    for name, size in MODEL_SIZES.items():
        target = directory / name
        if target.is_file() and target.stat().st_size == size:
            continue
        target.unlink(missing_ok=True)
        part = directory / (name + ".part")
        (directory / VERIFIED).unlink(missing_ok=True)
        fetch(name, size, part, tls)
        actual = part.stat().st_size if part.exists() else -1
        if actual != size:
            raise SystemExit(f"{name}: expected {size} bytes, got {actual}. Run the installation again.")
        if name in MODEL_SHA256 and sha256(part) != MODEL_SHA256[name]:
            part.unlink()
            raise SystemExit(f"{name}: checksum mismatch. The damaged file was removed; run the installation again.")
        part.rename(target)
    if not (directory / VERIFIED).exists():
        for name, expected in MODEL_SHA256.items():
            if sha256(directory / name) != expected:
                (directory / name).unlink()
                raise SystemExit(f"{name}: checksum mismatch. The damaged file was removed; run the installation again.")
        (directory / VERIFIED).touch()
    print(f"VoxCPM2 weights are ready in {directory}", flush=True)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    main(Path(sys.argv[1]).expanduser().resolve())
