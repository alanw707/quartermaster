# Spec: milestone fourteen, Browser integration and visual verification

Status: spec written 2026-12-12 from `grilling.md` (every default taken, at the developer's request); tickets 01–04 not started.

Labels: ready-for-agent

## Problem Statement

The model cannot see the app it builds. A broken click or a layout regression is found only by the developer.

## Solution

- A sandboxed browser tool on approved origins, recorded.
- Visual checks with screenshots and console errors as evidence, compared to baselines.

## User Stories

1. As a developer, I want the session to open my local app in an isolated browser, so that it can see what it built without touching my own browser.
2. As a developer, I want browsing limited to origins I approve, so that the agent never wanders.
3. As a developer, I want screenshots and console errors attached to the criterion they support, so that visual claims carry evidence.
4. As a developer, I want visual checks against baselines, so that a layout regression fails like a test.

## Implementation Decisions

- `src/browser/`: a Playwright-driven Edge with a temporary profile per session, closed with it.
- The `browser` tool, its origin check before every navigation, `browser_action` events with screenshots stored by SHA-256.
- Visual checks in the checks config: steps, expected text, baseline image and threshold; baselines under `.quartermaster/visual/`.

## Testing Decisions

- A fixture app with a broken button and a shifted layout: the visual check catches both, shows the evidence, and passes after the fixes.
- Navigation to an unapproved origin is refused and recorded.

## Out of Scope

Remote browsers, mobile emulation beyond viewport size, recording videos.

## Further Notes

- ADR-0028: the browser is isolated per session and limited to approved origins. Written in ticket 01.
- New GLOSSARY terms: Visual Check.
