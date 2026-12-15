import { requireUserBar } from "../../auth/user-bar.js";
import { onAuthSuccess } from "../../auth/auth_dialog.js";
import { initializeGamePanels } from "../game_compact_panels.js";
import { InteractionPageInput } from "./interaction_input.js";
import { InteractionOnline } from "./interaction_online.js";
import { InteractionPageOutput } from "./interaction_output.js";

const online = new InteractionOnline();
let output;

const input = new InteractionPageInput({
  online,
  onControlError: (error) => output.showControlError(error),
  onActionError: (error) => output.showActionError(error),
  onDraftChange: () => output.render(),
  onExportCached: () => output.exportCachedReplay(),
});

output = new InteractionPageOutput(online, input);

if (await requireUserBar()) {
  onAuthSuccess(() => online.refreshAuthentication());
  input.bindControls();
  output.initialize();
  initializeGamePanels("game-settings");
  online.connect();
}
