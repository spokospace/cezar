-- Flow ↔ template provenance, powering the "update available" badge + Sync
-- button on /workflows (versioned starter templates).
--
--   * `template_id`      — the FLOW_TEMPLATES id this flow was created from
--                          (e.g. 'spec-to-roadmap'). NULL for hand-built flows
--                          and for flows created before this column existed
--                          (those are matched back to a template by name at
--                          read time, and get `template_id` pinned on first Sync).
--   * `template_version` — the template `version` this flow is synced to. When
--                          the in-code template version is higher, the flow is
--                          "outdated" and the UI offers a Sync (which overwrites
--                          `steps` + `triggers` from the template, preserving the
--                          flow's name + paused state). NULL ⇒ treated as 0.
--
-- Editing a flow by hand does NOT clear these — provenance survives manual
-- edits; Sync simply re-applies the template (manual changes are overwritten,
-- with a confirm in the UI).

alter table flows add column template_id      text null;
alter table flows add column template_version integer null;
