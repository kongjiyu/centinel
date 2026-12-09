# Checkout design

The checkout module validates the supplied quantity before calculating the total.
The validation branch accepts whole-number quantities from 1 to 10 inclusive.
Invalid quantities return an error result. Valid quantities return the quantity and total in cents.
