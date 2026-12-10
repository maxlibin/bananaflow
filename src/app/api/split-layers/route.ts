import { host } from "../../../host";
import { createLayersRoute } from "../../../lib/routes/advanced-ops";

export const maxDuration = 300;

export const { POST } = createLayersRoute(host);
