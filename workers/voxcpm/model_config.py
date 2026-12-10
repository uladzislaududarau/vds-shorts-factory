"""Pinned VoxCPM2 weights. Standard library only: Factory reads these values without the engine's environment."""
import os
from pathlib import Path

MODEL_REPO = "mlx-community/VoxCPM2-4bit"
MODEL_REVISION = "dc9e5c187858da5f4a13dc4c247e297339216381"
# Exact sizes of the pinned revision: a file with another size is incomplete or foreign.
MODEL_SIZES = {
    "config.json": 5332,
    "model.safetensors": 2297215329,
    "special_tokens_map.json": 1632,
    "tokenizer.json": 3676772,
    "tokenizer_config.json": 4952,
}
MODEL_SHA256 = {"model.safetensors": "25bddc99a7cc6d28214f12dd676ed0afa9b0a805d6477f85c275bb113cb8acee"}
MODEL_FILES = tuple(MODEL_SIZES)
MODEL_BYTES = sum(MODEL_SIZES.values())
MODEL_DIR = Path(os.environ.get("GOLOS_MODEL_DIR", Path(__file__).parent / "model")).expanduser().resolve()


def model_available(directory=None):
    directory = Path(directory or MODEL_DIR)
    return all((directory / name).is_file() and (directory / name).stat().st_size == size
               for name, size in MODEL_SIZES.items())
