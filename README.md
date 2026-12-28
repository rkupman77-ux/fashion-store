# Fashion Store

Separate ladies-fashion storefront for sarees, suits, kurtis, gowns and dresses priced below ₹1,000.

## Stack
- Node.js + Express
- Supabase Postgres + private Storage bucket
- Render web service

## Environment variables
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY` (server only; never put in browser code)
- `ADMIN_PASSWORD` (use a strong unique password)
- `PAYMENT_QR_IMAGE_URL` (verified store QR image URL)
- `PAYMENT_UPI_ID` (verified UPI ID, optional if QR is configured)

## Database setup
Run `supabase/schema.sql` in the SQL editor of the NEW Fashion Store Supabase project. Do not use the existing Raja Game / Smartpay project.

## Local run
```sh
npm install
npm start
```

The health endpoint is `/healthz`. Payment submission stays disabled until the owner configures a verified QR or UPI destination. Orders are held as pending until an admin verifies the payment screenshot.

## Admin API
Use `x-admin-password` header with the configured `ADMIN_PASSWORD`:
- `GET /api/admin/orders`
- `PATCH /api/admin/orders/:id` with JSON `{"status":"approved"}` or `{"status":"rejected"}`
- `POST /api/admin/products` to add products

This first deployment is a storefront/backend foundation. Add a dedicated admin dashboard and verified catalog before opening to customers.