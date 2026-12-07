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
    // Called automatically for every new order in the queue
    processMessage: async (message: ServiceBusReceivedMessage) => {
      const order = message.body;
      if (!order?.id) {
        console.warn("Message has no order id, skipping");
        return;
      }

      // The order enters Cosmos DB only here, already being processed
      const doc = {
        ...order,
        status: "processing",
        processingAt: new Date().toISOString(),
      };

      try {
        await ordersContainer.items.create(doc);
        console.log(`Order ${order.id} saved as processing`);
      } catch (err: any) {
        // Idempotent: a duplicate message for an order that is already saved is ignored
        if (err.code === 409) {
          console.log(`Order ${order.id} already saved, skipping`);
          return;
        }
        throw err; // any other error: Service Bus redelivers the message later
      }
      // When this function returns without an error, Service Bus deletes the message
    },

    // Called for connection or processing errors; the receiver keeps listening
    processError: async (args) => {
      console.error(`Service Bus error (${args.errorSource}):`, args.error);
    },
  });

  console.log("Listening for new orders on Service Bus...");
}
