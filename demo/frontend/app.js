// Demo frontend (Cursor owns this folder). Plain JavaScript, no build step.
// Depends on the shapes documented at the top of backend/app.js.

const usersList = document.getElementById("users");
const ordersTable = document.getElementById("orders");
const ordersTitle = document.getElementById("orders-title");
const message = document.getElementById("message");
const form = document.getElementById("new-order");
let selectedUser = null;

async function api(path, options) {
  const res = await fetch(path, options);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? `${path} returned ${res.status}`);
  return body;
}

function showMessage(text, isError = false) {
  message.textContent = text;
  message.className = isError ? "error" : "";
  message.hidden = text === "";
}

function money(n) {
  return `$${n.toFixed(2)}`;
}

async function showOrders(user) {
  selectedUser = user;
  for (const b of usersList.querySelectorAll("button")) {
    b.setAttribute("aria-current", String(Number(b.dataset.id) === user.id));
  }
  ordersTitle.textContent = `Orders for ${user.name}`;
  const orders = await api(`/api/orders?userId=${user.id}`);
  const body = ordersTable.querySelector("tbody");
  body.replaceChildren(
    ...orders.map((o) => {
      const row = document.createElement("tr");
      const items = o.items.map((i) => `${i.quantity} × ${i.product}`).join(", ");
      for (const text of [o.id, items, money(o.total), o.status]) {
        const cell = document.createElement("td");
        cell.textContent = String(text);
        row.append(cell);
      }
      return row;
    }),
  );
  ordersTable.hidden = orders.length === 0;
  showMessage(orders.length === 0 ? "No orders yet." : "");
  form.hidden = false;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = new FormData(form);
  try {
    await api("/api/orders", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        userId: selectedUser.id,
        items: [
          {
            product: String(data.get("product")),
            quantity: Number(data.get("quantity")),
            unitPrice: Number(data.get("unitPrice")),
          },
        ],
      }),
    });
    form.reset();
    await showOrders(selectedUser);
  } catch (err) {
    showMessage(`Could not add the order: ${err.message}`, true);
  }
});

async function start() {
  const users = await api("/api/users");
  for (const user of users) {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.dataset.id = String(user.id);
    button.textContent = user.name;
    const email = document.createElement("small");
    email.textContent = user.email;
    button.append(email);
    button.addEventListener("click", () => showOrders(user).catch((e) => showMessage(e.message, true)));
    li.append(button);
    usersList.append(li);
  }
}

start().catch((err) => showMessage(`Could not load users: ${err.message}`, true));
