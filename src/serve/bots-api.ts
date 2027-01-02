import { BotConflict, BotInputError, library, saveBot } from "../bots.ts";
import { ApiError, json, type Router } from "./router.ts";
import { body } from "./live-contract.ts";

export function addBotRoutes(router: Router) {
  router.get("/api/bots/names", () => json(library().bots.filter(b => b.id.startsWith("custom-")).map(({ id, label }) => ({ id, label }))));
  router.get("/api/bots", () => json(library()));
  router.post("/api/bots", async ({ request }) => {
    try {
      return json(await saveBot(await body(request)));
    } catch (error) {
      if (error instanceof BotInputError) throw new ApiError(error instanceof BotConflict ? 409 : 400, error.message);
      throw error;
    }
  });
}
