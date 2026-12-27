// This directory holds repo-layout tooling only. Its own go.mod keeps it out of the root module zip that go install downloads; the files stay in the repository and scripts run them by path. Never go:embed from here. automation/release/modulesize gates the root module zip size.
module github.com/Pi-in-Go/PiG/automation/layout

go 1.26.0
