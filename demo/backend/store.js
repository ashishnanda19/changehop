// In-memory data. Every createStore() call starts from the same seed, so
// restarting the server (or each test) resets everything.

export function createStore() {
  const users = [
    { id: 1, name: "Ada Lovelace", email: "ada@example.com" },
    { id: 2, name: "Grace Hopper", email: "grace@example.com" },
    { id: 3, name: "Alan Turing", email: "alan@example.com" },
  ];
  const orders = [
    { id: 1, userId: 1, items: [{ product: "Notebook", quantity: 2, unitPrice: 4.5 }], total: 9, status: "paid" },
    { id: 2, userId: 2, items: [{ product: "Compiler", quantity: 1, unitPrice: 120 }], total: 120, status: "shipped" },
    { id: 3, userId: 1, items: [{ product: "Pencil", quantity: 10, unitPrice: 0.8 }], total: 8, status: "pending" },
  ];
  let nextUserId = 4;
  let nextOrderId = 4;

  return {
    listUsers: () => users,
    getUser: (id) => users.find((u) => u.id === id),
    addUser({ name, email }) {
      const user = { id: nextUserId++, name, email };
      users.push(user);
      return user;
    },
    listOrders: (userId) => (userId === undefined ? orders : orders.filter((o) => o.userId === userId)),
    getOrder: (id) => orders.find((o) => o.id === id),
    addOrder({ userId, items }) {
      const total = Math.round(items.reduce((sum, i) => sum + i.quantity * i.unitPrice, 0) * 100) / 100;
      const order = { id: nextOrderId++, userId, items, total, status: "pending" };
      orders.push(order);
      return order;
    },
  };
}
