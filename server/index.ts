import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import Stripe from 'stripe';
import { pool, checkDbConnection } from './db';
import { sendOrderEmails } from './services/email';

dotenv.config();

const app = express();
const port = process.env.PORT || 3000;

// Initialize Stripe
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY || '', {
  apiVersion: '2024-12-18.acacia' as any, // Use latest API version available
});

// Middleware
app.use(cors());

// Webhook requires raw body
app.post('/webhook', express.raw({ type: 'application/json' }) as any, async (req, res) => {
  const sig = req.headers['stripe-signature'];
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  if (!sig || !webhookSecret) {
    res.status(400).send('Webhook Error: Missing signature or secret');
    return;
  }

  let event: Stripe.Event;

  try {
    event = stripe.webhooks.constructEvent(req.body, sig, webhookSecret);
  } catch (err: any) {
    res.status(400).send(`Webhook Error: ${err.message}`);
    return;
  }

  // Handle the event
  if (event.type === 'checkout.session.completed') {
    const session = event.data.object as Stripe.Checkout.Session;
    
    // Trigger emails
    if (session.customer_details?.email) {
      await sendOrderEmails(
        session.customer_details.email, 
        session.id, 
        (session.amount_total || 0) / 100
      );
    }
  }

  res.json({ received: true });
});

// Standard JSON middleware for other routes
app.use(express.json() as any);

// Routes
app.get('/api/products', async (req, res) => {
  try {
    // Try DB first
    const [rows] = await pool.query('SELECT * FROM products');
    res.json(rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Database error' });
  }
});

app.get('/api/products/:id', async (req, res) => {
  try {
    const [rows]: any = await pool.query('SELECT * FROM products WHERE id = ?', [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Product not found' });
    
    // Parse JSON details if stored as string in DB
    const product = rows[0];
    if (typeof product.details === 'string') {
        product.details = JSON.parse(product.details);
    }
    
    res.json(product);
  } catch (error) {
    res.status(500).json({ error: 'Database error' });
  }
});

app.post('/api/create-checkout-session', async (req, res) => {
  try {
    const { items } = req.body; // Expecting CartItem[]

    const lineItems = items.map((item: any) => ({
      price_data: {
        currency: 'usd',
        product_data: {
          name: item.name,
          images: [item.imageUrl],
        },
        unit_amount: Math.round(item.price * 100),
      },
      quantity: item.quantity,
    }));

    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      line_items: lineItems,
      mode: 'payment',
      success_url: `${req.headers.origin}/#/success`,
      cancel_url: `${req.headers.origin}/#/`,
    });

    res.json({ url: session.url });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

app.listen(port, () => {
  console.log(`Server running on port ${port}`);
  checkDbConnection();
});