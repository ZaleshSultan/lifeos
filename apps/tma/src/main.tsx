import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";
import { telegram } from "./telegram";
import { telegramStudyLaunch } from "./lib/study-launch";

telegram.ready();
telegram.expand();
telegram.applyTheme();
const launch = telegramStudyLaunch(
  new URL(window.location.href),
  telegram.initData,
);
if (launch) window.history.replaceState(null, "", launch);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
      staleTime: 20_000,
    },
  },
});

createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </React.StrictMode>,
);
