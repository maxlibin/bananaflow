import { host } from "../../../host";
import { createRegionEditRoute } from "../../../lib/routes/advanced-ops";

export const maxDuration = 300;

export const { POST } = createRegionEditRoute(host);
