"""Start the console: python -m sentinelops"""

import argparse

import uvicorn

from .api import create_app

parser = argparse.ArgumentParser(prog="python -m sentinelops")
parser.add_argument("--port", type=int, default=8000)
args = parser.parse_args()
# Loopback only, and not configurable: there is no authentication.
uvicorn.run(create_app(), host="127.0.0.1", port=args.port)
