/**
 * Public surface of the translation layer.
 *
 * The core package's `i18n/core` holds everything that works without React
 * (dictionaries, plural and number formatting, device detection); the ui
 * package's `i18n` holds the React context and its hook, shared with the MCP
 * server's review page. Consumers import from here and need not care which is which.
 */
export * from "@presenter-garage/core/i18n/core";
export * from "@presenter-garage/ui/i18n";
