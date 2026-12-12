# About

## Why

ProPresenter gives you no way to answer "what changed in the media bin since
last week?", or "is this file in here twice?". Nothing existing fills that gap
either — the community projects around ProPresenter are either live remote
controls (ProWebRemote, ProPresenter-API) or parsers for the pre-7 XML format
(ProPresenter-Parser). This reads the actual Pro7 files.

The name is deliberate: a garage is where the tools live, so new ones can be
added without the name fighting them.

## Status

Working: the **Presentations** checker and its fixes, and the **Media Bin**
tool — diff, audit, browse, reorganise and export — with the fidelity gate
behind everything written, English and French, and light, dark or system
appearance. Also the **MCP server**, which reads everything the app does and
edits slide text line by line under the same four write guards in
[AGENTS.md](../AGENTS.md), and the **command line**, which compares two workspaces
and writes a report to review them in, and turns the choices made there into
a plan to tick and apply.

## Licence

This program is free software: you can redistribute it and/or modify it under
the terms of the GNU General Public License as published by the Free Software
Foundation, either version 3 of the License, or (at your option) any later
version.

This program is distributed in the hope that it will be useful, but WITHOUT ANY
WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A
PARTICULAR PURPOSE. See the GNU General Public License for more details. You
should have received a copy of the licence along with this program — see
[LICENSE](../LICENSE), or <https://www.gnu.org/licenses/>.

The vendored schema in `packages/core/proto/` is a separate work, MIT-licensed by its author
and kept under its own notice at
[`packages/core/proto/LICENSE-ProPresenter7-Proto`](../packages/core/proto/LICENSE-ProPresenter7-Proto). MIT is
GPL-compatible, so the combination distributes cleanly under the GPL.
