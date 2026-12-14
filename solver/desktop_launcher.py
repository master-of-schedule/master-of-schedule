"""PyInstaller entry point for the Windows desktop companion."""

import argparse
from pathlib import Path

from draft_solver.desktop import main


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--smoke-marker", type=Path, help=argparse.SUPPRESS)
    main(parser.parse_args().smoke_marker)
