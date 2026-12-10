# Sample Shop design specification

## Catalogue

The browser loads public product IDs, names and prices from GET /api/products. It formats catalogue prices in USD with two decimal places.

## Checkout

POST /api/orders receives product IDs, quantities and an optional discount code. The server first checks sign-in and resolves each product. It accepts whole-number quantities from 1 to 10 inclusive. It returns HTTP 400 with a quantity error for any other quantity, before adding the order to the in-memory store.

After the inputs pass validation, the order service computes the subtotal, applies any valid discount and stores the order. The route returns HTTP 201 with the saved order. The confirmation shows the order number and final discounted amount in USD with two decimal places, then clears the cart.

If the server rejects checkout, the browser shows the returned error and keeps the cart available for correction and resubmission.

## Order privacy

GET /api/orders/:id returns a saved order only to its owner. A missing order and an order owned by another shopper both return the same 404 message.
