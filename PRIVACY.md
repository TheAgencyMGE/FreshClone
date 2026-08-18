# FreshClone Privacy Policy

**Effective date: August 18, 2026**

FreshClone is designed to work locally inside Visual Studio Code.

## Data collection

FreshClone does **not** collect, transmit, sell, store remotely, or monetize personal data, source code, workspace files, diagnostics, usage analytics, telemetry, identifiers, or environment-variable values.

## What FreshClone reads locally

To diagnose project setup, FreshClone may read project metadata and configuration files such as `package.json`, lockfiles, `.nvmrc`, `.node-version`, `.env.example`, `.env`, Python project files, Docker files, `.gitmodules`, and other supported project manifests. Environment files are used only to compare variable **names**. Values are not included in FreshClone reports.

## Local command checks

In a trusted workspace, FreshClone may locally invoke version commands such as `node --version`, `npm --version`, `python --version`, `docker --version`, `go version`, `cargo --version`, `java --version`, and `dotnet --version`. It may also probe localhost ports to identify likely development-port collisions.

FreshClone does not run these checks in VS Code Restricted Mode.

## Fix actions

FreshClone never silently runs install or startup commands. Terminal commands and file-writing fixes require an explicit user action. Creating `.env` copies an existing template only after confirmation and will not overwrite an existing `.env` file.

## Network access

FreshClone itself does not make outbound network requests. A command you explicitly choose to run, such as `npm install`, may use the network according to that tool's own behavior and policies.

## Changes

Material privacy changes will be documented in the repository and release notes before or with the affected release.

## Contact

For privacy questions, open an issue in the FreshClone GitHub repository.
