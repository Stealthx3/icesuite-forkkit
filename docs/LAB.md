# Lab

icesuite-forkkit tests in a libvirt lab guest (VM Lab Standard v1.2) through devkit's `icesuite lab`,
watchable in Virtual Machine Manager. CI runs the same tests on GitHub's runners.

## Host (from lab.sh doctor)

Recorded per machine in `~/.config/icesuite/machine.json`, never here.

## Guest decision (§2)

VM on the Debian 13 base: plain Node and git, but the tests and the gate runs reach GitHub over HTTPS, and a
VM keeps them off the workstation.

## Guests (watch in virt-manager → QEMU/KVM)

| Guest | Role | Use |
| --- | --- | --- |
| `lab-icesuite-forkkit-main` | main | Node 22 and 24, devkit 1.0.0, `npm test`, gate runs of `icesuite fork status` |

At most 3 lab guests run at once on the host, across every project. Shut the guest down (`down`) at the
end of each work unit.

## Provisioning

- `scripts/provision.sh`: Node 22 and 24 from the official release tarballs (checksums verified), git, rsync,
  and devkit 1.0.0 from its GitHub release.

## Commands

- Tests: `icesuite lab run 'npm test 2>&1 | tail -n 30'`
- Both Node versions: `icesuite lab run 'bash scripts/test-matrix.sh'`
- Gate P0: `icesuite lab run 'bash scripts/gate-p0.sh'`
- Gate P2: `icesuite lab run 'node scripts/gate-p2-adopt.mjs'`
- Gate P1: `icesuite lab run 'bash scripts/gate-p1-mirror.sh; node scripts/gate-p1-markers.mjs'`

## Host exceptions

None.

## Log

- 2026-11-30: lab set up (`lab.env`); P0 and P1 gates run in the guest.
- 2026-11-30: paused by the owner before P2's lab run (host was at 3 guests); guest shut down. See `docs/HANDOFF.md`.
