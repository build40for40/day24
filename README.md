# Day 24

A 40 for 40 app: a workout coach that plans your week, logs what you did and remembers your injuries. Day 24 of [40 for 40](https://build40for40.com), built live on Twitch from London.

## Develop

```sh
pnpm install
pnpm dev        # the landing page, at http://localhost:8787/day24/
pnpm test       # every package's tests
pnpm typecheck
```

The coach itself is a Worker in [workers/coach](workers/coach/README.md), which also says how to connect it to Claude and ChatGPT. The plan is in [docs/plan.md](docs/plan.md) and the contract in [docs/spec.md](docs/spec.md).

## Deploy

Live at https://build40for40.com/day24/. Merging to `main` deploys the landing page and the coach Worker. Pull requests get a preview link for the landing page in a comment.

## Licence

[MIT](LICENSE). Use it, fork it, ship it.
