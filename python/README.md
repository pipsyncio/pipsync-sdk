# PipSync SDK for Python

The Python package for the [PipSync SDK](https://github.com/pipsyncio/pipsync-sdk).
It has no runtime dependencies, does not read credentials from the environment,
and defaults to a local mock server. Successful response fields are validated
without coercion; fields omitted under the public OpenAPI snapshot remain
`None` and never receive invented business defaults.

Until the first PyPI publication, install from a source checkout:

```sh
git clone https://github.com/pipsyncio/pipsync-sdk.git
python -m pip install ./pipsync-sdk/python
```

After the first PyPI publication, use `python -m pip install pipsync-sdk`.

```python
from pipsync import PipSyncClient

client = PipSyncClient(
    api_key="replace_with_your_api_key",
    base_url="https://app.pipsync.io/api/v1",
)

for signal in client.list_signals(limit=20).data or ():
    print(signal.instrument, signal.direction)
```

See the repository README for report exports, schedules, webhook verification,
security guidance, and local development commands.
