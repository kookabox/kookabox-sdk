"""langchain-tests 1.2.0 still expects two things that deepagents 0.7 changed: `write()` replaces a file that is there, and
`glob()` gives absolute paths. Both come from deepagents itself, so these tests fail for every sandbox."""

from __future__ import annotations

import pytest

OUTDATED = {
    "test_write_existing_file_fails",
    "test_glob",
    "test_glob_basic_pattern",
    "test_glob_with_directories",
    "test_glob_hidden_files_explicitly",
    "test_glob_with_character_class",
    "test_glob_with_question_mark",
}


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    for item in items:
        if item.name in OUTDATED:
            item.add_marker(pytest.mark.xfail(reason="langchain-tests 1.2.0 expects what deepagents did before 0.7"))
