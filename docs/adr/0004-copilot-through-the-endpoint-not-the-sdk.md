# Copilot through the endpoint, not the official SDK

Quartermaster talks to GitHub Copilot the way OpenCode and Pi do: device-flow login, then direct calls to the Copilot API. The official Copilot SDK embeds Copilot's own agent loop, which builds the prompts itself, and that removes the control over, and visibility of, what is sent, which is the reason this harness exists.

## Consequences

GitHub officially supports OpenCode on this route and bills third-party coding agents, but has not blessed arbitrary clients, so this must be stated plainly in the documentation before any public release. Each organisation's own Copilot policy applies. Context limits must be read from Copilot's model listing at runtime, as they can be lower than the native provider's.
