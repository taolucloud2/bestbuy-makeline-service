import {
  ServiceBusClient,
  ServiceBusReceivedMessage,
} from "@azure/service-bus";
import { ordersContainer } from "./cosmos";

export function startConsumer(): void {
  const sbClient = new ServiceBusClient(
    process.env.SERVICEBUS_CONNECTION_STRING!,
  );
  const receiver = sbClient.createReceiver(
    process.env.SERVICEBUS_QUEUE || "orders",
  );

  receiver.subscribe({
    // Called automatically for every new message in the queue
    processMessage: async (message: ServiceBusReceivedMessage) => {
      const orderId = message.body?.id;
      if (!orderId) {
        console.warn("Message has no order id, skipping");
        return;
      }

      // Read the latest version of the order from Cosmos DB
      const item = ordersContainer.item(orderId, orderId);
      const { resource: order } = await item.read();

      if (!order) {
        console.warn(`Order ${orderId} not found in Cosmos DB, skipping`);
        return;
      }

      // Idempotent: only a pending order moves to processing.
      // A duplicate or late message for an order that already moved on is ignored.
      if (order.status !== "pending") {
        console.log(`Order ${orderId} is already ${order.status}, skipping`);
        return;
      }

      order.status = "processing";
      order.processingAt = new Date().toISOString();

      // Optimistic concurrency: fails if someone changed the order since we read it.
      // If it fails, the error makes Service Bus redeliver the message later.
      await item.replace(order, {
        accessCondition: { type: "IfMatch", condition: order._etag },
      });

      console.log(`Order ${orderId} moved to processing`);
      // When this function returns without an error, Service Bus deletes the message
    },

    // Called for connection or processing errors; the receiver keeps listening
    processError: async (args) => {
      console.error(`Service Bus error (${args.errorSource}):`, args.error);
    },
  });

  console.log("Listening for new orders on Service Bus...");
}
