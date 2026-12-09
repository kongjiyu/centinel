# Sample Shop design specification

## Catalogue

The browser's catalogue view loads products from `GET /api/products`. The product module supplies IDs, names, and unit prices. The browser view formats prices in USD.

## Checkout and confirmation

The browser cart sends product IDs, quantities, and an optional discount code to `POST /api/orders`. The server's order module calculates the final total and stores the order in memory. The route returns HTTP 201 with the saved order ID and total.

For REQ-5, the browser renders the returned order number and subtotal before any discount, then clears the cart.
