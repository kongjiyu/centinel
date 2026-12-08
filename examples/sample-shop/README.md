# Sample Shop

A tiny web shop for trying Centinel. It has sign-in, a product list, a cart and checkout.

Use the three documents together when assessing project artifacts. If your installed Sample Shop copy predates these fixtures, select this repository folder to use the current requirements.

- [Product requirements](docs/requirements.md)
- [Design specification](docs/design.md)
- [Coding standards](docs/coding-standards.md)

> **It has bugs on purpose.** Sample Shop is a practice target. Do not reuse its code.

## Run it

Requires Node.js 18 or newer. There are no dependencies to install.

```bash
node server.js
```

Open <http://localhost:4100>. Set `PORT` to use a different port.

Demo accounts (fictional, for this sample only):

| Email | Password |
| --- | --- |
| `demo@example.com` | `demo-password-123` |
| `alex@example.com` | `alex-password-456` |

## Answer key

The list of planted problems is kept outside this folder, in [`../sample-shop-answers.md`](../sample-shop-answers.md), so it does not leak into the code Centinel reviews.
