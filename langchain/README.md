# langchain-kookabox

[KookaBox](https://kookabox.dev) as the sandbox of a LangChain [Deep Agent](https://docs.langchain.com/oss/python/deepagents/overview): the agent runs its commands and keeps its files in an isolated Linux box, not on your computer.

> **KookaBox is a free preview (beta), open to everyone.** You need an API key to use this package: [sign up](https://app.kookabox.dev/sign-up), no card needed.

```bash
pip install langchain-kookabox
```

Make a key at [app.kookabox.dev/keys](https://app.kookabox.dev/keys) and set it as `KOOKABOX_API_KEY`. The model below also needs `ANTHROPIC_API_KEY`. Then:

```python
from deepagents import create_deep_agent
from deepagents.backends import CompositeBackend
from kookabox import KookaBox
from langchain_kookabox import KookaBoxSandbox

box = KookaBox().boxes.create(name="agent")
try:
    sandbox = KookaBoxSandbox(box=box)
    agent = create_deep_agent(
        model="anthropic:claude-sonnet-5-6",
        backend=CompositeBackend(default=sandbox, routes={}, artifacts_root="/workspace/.agent"),
    )
    result = agent.invoke({"messages": [{"role": "user", "content": "Write fib.py, which prints 10 Fibonacci numbers, and run it."}]})
    print(result["messages"][-1].text)
finally:
    box.delete()
```

`artifacts_root` is where Deep Agents saves long output, so that it doesn't fill the model's context. Its default is `/`, where the agent may not write.

## Good to know

- Commands run in `/workspace`, as the user `sandbox`.
- A command is stopped after 900 seconds, the most KookaBox allows. For less: `KookaBoxSandbox(box=box, timeout=120)`. The agent can also choose a time for each command.
- KookaBox keeps the first 4 MB of a command's output. When there was more, the result says `truncated`.
- One upload is up to 100 MB. Uploads and downloads need an absolute path that doesn't go through a symlink.
- The box is yours: this package never stops or deletes it. For its other options, such as `image`, `packages` and `secrets`, see the [Python SDK](https://docs.kookabox.dev/start/python-sdk).
- Problems with a path come back in the result. Everything else, such as a wrong API key, raises a [`KookaBoxError`](https://docs.kookabox.dev/good-to-know/errors).
- [What changed in each version](https://github.com/kookabox/kookabox-sdk/blob/main/langchain/CHANGELOG.md).

## Deep Agents Code

With this package installed next to [Deep Agents Code](https://docs.langchain.com/oss/deepagents/code/remote-sandboxes):

```bash
dcode --sandbox kookabox
```

It makes a box and deletes it at the end. To use a box you already have, add `--sandbox-id` and its id: that one is kept.

On Windows, `dcode` 0.1.88 stops at the start with `Unable to configure formatter 'simple'`. `pip install colorama` solves it.

## Tests

```bash
pip install --editable . --group dev
python -m pytest
```

LangChain's standard tests for sandboxes run only when `KOOKABOX_API_KEY` is set. They make one box and delete it.
