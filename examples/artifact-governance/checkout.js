export function checkout(quantity) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) {
    return { error: 'Quantity must be a whole number from 1 to 10.' };
  }
  return { quantity, totalCents: quantity * 500 };
}
