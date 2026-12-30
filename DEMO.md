# Plinth demo walkthrough

Open the storefront and use **Try as shopper**. You get a private store with a bag, order history, products, departments and a staff audit trail. Use fictional details only. The demo lasts two hours from creation and is shared by tabs in the same browser profile.

1. Select **Try as administrator**. Open **Overview** for sales, orders ready to ship and low stock.
2. Go to **Products** and add an item. Pick a category, price and opening stock. Add an image URL or upload a JPEG, PNG or WebP file up to 2 MB when Cloudinary is configured.
3. Switch to **Try as shopper**. Search for the item, add it to the bag and check out. Use Stripe's [test card](https://docs.stripe.com/testing) `4242 4242 4242 4242`, a future expiry and any three-digit CVC. Never use a real card. No physical delivery takes place.
4. Open the receipt. After Stripe confirms the payment, the status becomes paid. For an interrupted payment, open **Your orders** and choose the pending receipt to resume or cancel.
5. Switch back to staff and mark that order shipped, then delivered. Check **Inventory** and **Audit log**. Switch back to see the final receipt.
6. Choose **Reset demo** to open a fresh store. **Exit demo** returns to ordinary account access. Both discard the previous demo. A different browser profile receives a separate store.

## Operator notes

The public catalogue is seeded separately from private records. Normal registration creates persistent accounts outside the resettable environment. Staff demo sessions cannot access those accounts. Development login credentials do not grant access to a freshly seeded portfolio database.

Demo stores use dedicated PostgreSQL schemas. A signed HttpOnly cookie identifies a store and access tokens are bound to it. The Stripe webhook selects a store from verified event metadata. Redis checkout keys and login counters are scoped by store. The initial limits are 24 active stores, 10 starts per minute across the service and five uploads per store.

Expired stores become inaccessible immediately. A background sweep removes their temporary uploads and drops only the associated demo schema. This can be delayed while the host sleeps or a provider is unavailable. Stripe's sandbox event history and ordinary registered accounts are separate from this cleanup.

For an isolated local smoke test, use a disposable database named `plinth_demo` on localhost. Set `DATABASE_URL` explicitly in the shell, use local Redis, run the portfolio seed once, then run `npm run test:demo`. The script stubs external delivery and uses the Stripe SDK to sign a local test event. It exercises the API, order, payment, inventory, role and reset boundaries.
