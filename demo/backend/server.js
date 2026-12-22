// Start the demo: `npm start`, then open http://localhost:3000
import { createApp } from "./app.js";

const port = Number(process.env.PORT ?? 3000);
createApp().listen(port, () => console.log(`demo running at http://localhost:${port}`));
