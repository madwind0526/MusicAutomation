import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Ports are allocated centrally in C:\Claude\PORTS.md - do not change them without updating it.
export default defineConfig({
  plugins: [react()],
  server: {
    // Without an explicit host Vite binds to [::1] only, so http://127.0.0.1:5181 refuses the
    // connection while http://localhost:5181 works. Pin both loops to IPv4 so either URL opens.
    host: "127.0.0.1",
    port: 5181,
    // Fail loudly instead of silently sliding to 5182, which would leave start.bat and stop.bat
    // killing the wrong port.
    strictPort: true,
    proxy: {
      "/api": "http://127.0.0.1:4312",
    },
  },
});
