"""Replay a scenario to stdout as JSON lines."""

import argparse

from ..config import Settings
from ..schemas import Scenario
from .generator import generate, replay


def main() -> None:
    parser = argparse.ArgumentParser(prog="python -m sentinelops.simulator")
    parser.add_argument("scenario", choices=[s.value for s in Scenario])
    parser.add_argument("--seed", type=int, default=None)
    args = parser.parse_args()
    seed = Settings().seed if args.seed is None else args.seed
    bundle = generate(Scenario(args.scenario), seed)
    for record in replay(bundle.metrics, bundle.logs):
        print(record.model_dump_json())


if __name__ == "__main__":
    main()
