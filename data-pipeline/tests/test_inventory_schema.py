from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from gaph_browser_data.source_run import inspect_source_run
from run_fixture import create_source_run


class InventorySchemaTests(unittest.TestCase):
    def test_schema_declares_the_generated_top_level_contract(self) -> None:
        repository = Path(__file__).resolve().parents[2]
        schema = json.loads(
            (
                repository / "packages/contracts/source-run-inventory.schema.json"
            ).read_text()
        )
        with tempfile.TemporaryDirectory() as directory:
            inventory = inspect_source_run(create_source_run(Path(directory)))

        self.assertEqual(
            schema["$schema"], "https://json-schema.org/draft/2020-12/schema"
        )
        self.assertEqual(set(schema["required"]), set(inventory))
        self.assertEqual(set(schema["properties"]), set(inventory))
        self.assertFalse(schema["additionalProperties"])


if __name__ == "__main__":
    unittest.main()
