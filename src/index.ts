import "dotenv/config";
import express from "express";
import cors from "cors";
import { ordersContainer } from "./cosmos";
import { startConsumer } from "./consumer";

const app = express();
app.use(cors());
app.use(express.json());

// ---------- Health check (used by Kubernetes probes) ----------
app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

// ---------- List orders for store-admin ----------
// Default: all open orders (pending + processing)
// ?status=fulfilled, ?status=pending, ?status=processing, or ?status=all
app.get("/api/orders", async (req, res) => {
  const status = (req.query.status as string | undefined) || "open";

  let querySpec;
  if (status === "open") {
    querySpec = {
      query:
        "SELECT * FROM c WHERE c.status != @status ORDER BY c.createdAt DESC",
      parameters: [{ name: "@status", value: "fulfilled" }],
    };
  } else if (status === "all") {
    querySpec = { query: "SELECT * FROM c ORDER BY c.createdAt DESC" };
  } else {
    querySpec = {
      query:
        "SELECT * FROM c WHERE c.status = @status ORDER BY c.createdAt DESC",
      parameters: [{ name: "@status", value: status }],
    };
  }

  try {
    const { resources } = await ordersContainer.items
      .query(querySpec)
      .fetchAll();
    res.json(resources);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to list orders" });
  }
});

// ---------- Get one order ----------
app.get("/api/orders/:id", async (req, res) => {
  try {
    const { resource } = await ordersContainer
      .item(req.params.id, req.params.id)
      .read();
    if (!resource) return res.status(404).json({ error: "Order not found" });
    res.json(resource);
  } catch (err: any) {
    if (err.code === 404)
      return res.status(404).json({ error: "Order not found" });
    console.error(err);
    res.status(500).json({ error: "Failed to read order" });
  }
});

// ---------- Fulfill an order (employee clicks "Complete") ----------
app.patch("/api/orders/:id", async (req, res) => {
  if (req.body.status !== "fulfilled") {
    return res
      .status(400)
      .json({ error: "Only status 'fulfilled' is allowed" });
  }

  const item = ordersContainer.item(req.params.id, req.params.id);

  try {
    const { resource: order } = await item.read();
    if (!order) return res.status(404).json({ error: "Order not found" });

    // Status only moves forward: a fulfilled order cannot be changed again
    if (order.status === "fulfilled") {
      return res.status(409).json({ error: "Order already fulfilled" });
    }

    order.status = "fulfilled";
    order.fulfilledAt = new Date().toISOString();

    // Optimistic concurrency: only write if nobody changed the order since we read it
    const { resource: updated } = await item.replace(order, {
      accessCondition: { type: "IfMatch", condition: order._etag },
    });
    res.json(updated);
  } catch (err: any) {
    if (err.code === 404)
      return res.status(404).json({ error: "Order not found" });
    if (err.code === 412) {
      return res
        .status(409)
        .json({ error: "Order was changed by someone else, please refresh" });
    }
    console.error(err);
    res.status(500).json({ error: "Failed to update order" });
  }
});

// ---------- Start the consumer and the HTTP server ----------
startConsumer();

const port = Number(process.env.PORT || 3001);
app.listen(port, () => {
  console.log(`makeline-service listening on port ${port}`);
});
