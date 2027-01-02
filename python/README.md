# KookaBox

Isolated Linux boxes for AI agents and code. This is the official SDK for Python.

> **KookaBox is a free preview (beta), open to everyone.** You need an API key to use this package: [sign up](https://app.kookabox.dev/sign-up), no card needed.

```bash
pip install kookabox
```

Or `uv add kookabox` or `poetry add kookabox`.

Make a key at [app.kookabox.dev/keys](https://app.kookabox.dev/keys) and set it as `KOOKABOX_API_KEY`. Then:

```python
from kookabox import KookaBox

kooka = KookaBox()
box = kooka.boxes.create(name="demo")

result = box.run("python3 -c 'print(2 + 2)'")
print(result.stdout, result.exit_code)

box.delete()
```

`run()` waits until the command is done. It doesn't raise when the command fails: look at `exit_code`.

A command is stopped after 60 seconds, unless you give it more time, up to 900 seconds:

```python
box.run("npm test", timeout_seconds=600)
```

To see the output while it runs:

```python
box.run("npm test", on_stdout=lambda text: print(text, end=""), on_stderr=lambda text: print(text, end=""))
```

If your program ends or the connection is lost, the command is stopped too. Start anything longer in the background.

## Programs in the background

A program in the box doesn't need a connection. It runs until it ends, you stop it, or the box stops.

```python
server = box.programs.start("npm run dev")

for part in server.output():
    print(part.text, end="")
    if "ready" in part.text:
        break  # The program goes on.

server.stop()
```

- `output()` also gives what was written before, up to the last 2 MB. It finds its way back after a lost connection.
- `wait()` waits for the end: `server.wait().exit_code`.
- Start it with `stdin=True` to send input: `program.write("yes\n")`, and `close_input()` when that was all.
- `box.programs.list()` shows what runs, and `box.programs.get(id)` gets one back, from another process too.
- A box runs up to 8 at a time. A quiet program doesn't keep a box awake.

## Files

```python
box.files.write("/workspace/notes.txt", "hello")
text = box.files.read("/workspace/notes.txt")

with open("photo.jpg", "rb") as photo:
    box.files.write("/workspace/photo.jpg", photo)
```

`read_bytes()` gives bytes. With `format="tar"` you read or write a whole folder as an archive.

## Show a web app

Start it in the background, listening on `0.0.0.0`:

```python
box.files.write("/workspace/site/index.html", "<h1>Hello</h1>")
box.programs.start("python3 -m http.server 8000 --bind 0.0.0.0 --directory site")
print(box.preview_url(8000))
```

Anyone with the link can open it. To let in only the people you send it to, make the links private:

```python
box.set_private_previews(True)
print(box.preview_url(8000))  # now with a secret key in it
box.new_preview_key()  # every link from before stops working
```

## Limit where a box can connect

For code that you don't trust, name the websites it may reach:

```python
box.set_network("list", ["api.example.com", "*.example.org", "packages"])
print(box.get_network().refused)  # the last websites it couldn't reach
```

`packages` stands for the sites of npm, pip and apt. `set_network("none")` blocks every website, and `set_network("open")` lifts the limit. To limit a box from the start, give `network` to `create()`. What it can't do: [the guide](https://docs.kookabox.dev/guides/limit-connections).

## Packages, secrets and sleep

```python
import os

box = kooka.boxes.create(
    packages={"npm": ["typescript"], "pip": ["pandas"]},
    secrets={"OPENAI_API_KEY": os.environ["OPENAI_API_KEY"]},
    sleep_after_seconds=900,
)
box.wait_for_packages()
```

To let programs in the box use a key but not read it, add `protected_sites={"OPENAI_API_KEY": ["api.openai.com"]}`. They get a stand-in, and the real key only goes to those sites. What it can't do: [the guide](https://docs.kookabox.dev/guides/secrets#protect-a-secret).

## Save a box and start new ones from it

Set a box up once, save it, and start as many as you like:

```python
twin = box.copy(name="experiment")  # a second box like it
snapshot = box.save_snapshot(name="tools installed")
snapshot.wait()  # a few seconds, or longer with many gigabytes
another = kooka.boxes.create(snapshot=snapshot.id)
```

A box from a snapshot also gets its start command, sleep setting and limit on connections, unless you give others. Secrets aren't saved: give them again. But a key that you wrote into a file is saved with the file. What else to know: [the guide](https://docs.kookabox.dev/guides/snapshots).

## See who did what

```python
for entry in kooka.audit_log.list(box_id=box.id, limit=20):
    print(entry.created_at, entry.action, entry.by.person and entry.by.person.name, entry.by.app, entry.exit_code)
```

The newest come first, and deleted boxes are in it too. The commands themselves are only there if an admin turned that on in the dashboard. What is recorded, and for how long: [the guide](https://docs.kookabox.dev/guides/audit-log).

## Async

`AsyncKookaBox` has the same methods and options, with `await` before each call. Only `preview_url()` needs no `await`, and a program's
output is read with `async for part in program.output()`.

```python
import asyncio
from kookabox import AsyncKookaBox

async def main():
    async with AsyncKookaBox() as kooka:
        box = await kooka.boxes.create(name="demo")
        one, two = await asyncio.gather(box.run("echo one"), box.run("echo two"))
        print(one.stdout, two.stdout)
        await box.delete()

asyncio.run(main())
```

Cancelling a task, or `asyncio.wait_for()`, closes its request. It needs asyncio: Trio doesn't work.

Up to 100 calls run at once and the rest wait. For more, pass your own `httpx.AsyncClient` as `http_client`, and close it yourself.

## When something goes wrong

```python
from kookabox import KookaBoxError

try:
    kooka.boxes.get("000000000000")
except KookaBoxError as err:
    if err.code != "not_found":
        raise
    print("No such box")
```

[All error codes](https://docs.kookabox.dev/good-to-know/errors). After "too many requests" the SDK waits and tries again. Calls that only read are also
repeated when the connection fails. Making a box, running a command or starting a program never is, because it could happen twice.

## Good to know

- Needs Python 3.10 or newer. It uses [httpx](https://www.python-httpx.org/), and has types for your editor.
- Version 0: names may still change. [What changed in each version](https://github.com/kookabox/kookabox-sdk/blob/main/python/CHANGELOG.md).
