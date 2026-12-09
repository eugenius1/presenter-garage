/**
 * What every `<script>` and `<style>` of the built review page carries as
 * its nonce, for the server to put its own in: apart from `built.ts`, which
 * throws when imported unbuilt, so the build can read it too.
 */
export const PAGE_NONCE = "__presenter_garage_nonce__";
