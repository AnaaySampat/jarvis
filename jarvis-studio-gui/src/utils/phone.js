import { usesLocalAssistant } from "./assistantRuntime";

/** The phone's app, not the desktop's. Fixed for as long as the page is open. */
export const IS_MOBILE = usesLocalAssistant();
