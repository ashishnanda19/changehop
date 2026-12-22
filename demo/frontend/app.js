// Demo frontend. Cursor owns this folder.
// It depends on the shapes returned by the backend's /api/users endpoints.

const list = document.getElementById("users");
const detail = document.getElementById("detail");

async function getJson(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${path} returned ${res.status}`);
  return res.json();
}

async function showUser(id) {
  const user = await getJson(`/api/users/${id}`);
  detail.textContent = `${user.name} <${user.email}>, ${user.role}`;
}

async function start() {
  const users = await getJson("/api/users");
  for (const user of users) {
    const li = document.createElement("li");
    li.textContent = user.name;
    li.addEventListener("click", () => showUser(user.id));
    list.append(li);
  }
}

start().catch((err) => {
  detail.textContent = `Could not load users: ${err.message}`;
});
