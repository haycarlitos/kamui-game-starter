# Third-party code

## dojo-starter

`world/` started from [dojoengine/dojo-starter](https://github.com/dojoengine/dojo-starter) at commit
`e1817fec5bbfd2f160b806913becff0fd0b637d1` (31 October 2025): the `Scarb.toml` shape, the
`dojo_dev.toml` profile with Katana's first development account, the `Direction` enum, the shape of
the `actions` contract and of the world test. The models and actions were rewritten for one model and
one action; nothing of the starter's README or assets was taken.

MIT License, Copyright (c) 2023 Dojo. The notice is reproduced here as the license requires.

```
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Kamui demo app

`client/server.ts` and `client/proxy.ts` follow `apps/demo-dapp` in the
[Kamui repository](https://github.com/starknet-innovation/kamui) (MIT).

## Dojo toolchain

`sozo`, `katana` and `torii` are used as installed tools, not vendored. Apache License 2.0.
