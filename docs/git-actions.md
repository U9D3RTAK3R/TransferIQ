# TransferIQ — Git Commands & Team Workflow Cheat Sheet

> **Repository:** `https://github.com/U9D3RTAK3R/TransferIQ.git`  
> **Default Branch:** `main`

A practical reference of useful `git` commands for collaborating smoothly across the TransferIQ frontend, backend, and AWS CDK modules.

## Contents

- [1. Repository Setup & Inspection](#1-repository-setup--inspection)
- [2. Branching & Daily Sync](#2-branching--daily-sync)
- [3. Inspecting Changes, Staging & Committing](#3-inspecting-changes-staging--committing)
- [4. Pushing, Pulling & Staying Up to Date](#4-pushing-pulling--staying-up-to-date)
- [5. Stashing Work in Progress](#5-stashing-work-in-progress)
- [6. Viewing History & Finding Bugs](#6-viewing-history--finding-bugs)
- [7. Resolving Merge / Rebase Conflicts](#7-resolving-merge--rebase-conflicts)
- [8. Undoing Mistakes Safely](#8-undoing-mistakes-safely)
- [9. Tags & Branch Cleanup](#9-tags--branch-cleanup)
- [10. Safety Rules for TransferIQ](#10-safety-rules-for-transferiq)

---

## 1. Repository Setup & Inspection

```bash
# Clone the repository (for new teammates)
git clone https://github.com/U9D3RTAK3R/TransferIQ.git
cd TransferIQ

# Check your current branch, staged changes, and untracked files
git status

# View configured remote URLs
git remote -v

# Set your author identity (once per machine or per repo)
git config user.name "Your Name"
git config user.email "you@example.com"
```

---

## 2. Branching & Daily Sync

Keep `main` always deployable. Do all new work in short-lived feature branches named by area (e.g., `feat/ingestion-adapter`, `feat/pwa-offline`, `fix/slack-calc`, `infra/cdk-stacks`).

```bash
# Update your local main branch before starting new work
git switch main
git pull origin main

# Create and switch to a new feature branch
git switch -c feat/ingestion-adapter

# List all local and remote branches
git branch -a

# Switch between existing branches
git switch main
git switch feat/ingestion-adapter

# Rename the current branch
git branch -m feat/better-branch-name
```

---

## 3. Inspecting Changes, Staging & Committing

```bash
# See unstaged changes line-by-line
git diff

# See staged changes ready to be committed
git diff --staged

# Stage specific files (recommended over blindly adding everything)
git add docs/02_Project_Plan_Setup_and_Prerequisites.md docs/03_Complete_Project_Workflow.md

# Stage all tracked & untracked changes in the current directory
git add .

# Interactive hunk-by-hunk staging (great for splitting unrelated edits)
git add -p

# Commit with a clear, descriptive message (Conventional Commits style)
git commit -m "feat(engine): implement conservative transfer slack calculation"

# Add forgotten file(s) or fix the last commit message (ONLY before pushing!)
git commit --amend --no-edit
git commit --amend -m "feat(engine): add arrival interval and slack math"
```

---

## 4. Pushing, Pulling & Staying Up to Date

```bash
# Push a new local branch and set upstream tracking
git push -u origin feat/ingestion-adapter

# Push subsequent commits on a tracked branch
git push

# Fetch latest remote branches/commits without modifying your working files
git fetch origin

# Reapply your local branch commits on top of the latest origin/main
git fetch origin
git rebase origin/main

# Pull remote changes cleanly with rebase (avoids unnecessary merge commits)
git pull --rebase origin main
```

---

## 5. Stashing Work in Progress

Need to switch branches quickly without committing half-finished code? Use `git stash`.

```bash
# Save uncommitted changes with a helpful note
git stash push -m "wip: testing DynamoDB observation schema"

# Include untracked new files in the stash as well
git stash push -u -m "wip: new adapter draft"

# List all saved stashes
git stash list

# Re-apply the latest stash and remove it from the stash list
git stash pop

# Apply a specific stash without deleting it
git stash apply stash@{0}

# Delete a stash you no longer need
git stash drop stash@{0}
```

---

## 6. Viewing History & Finding Bugs

```bash
# Compact visual commit graph across branches
git log --oneline --graph --decorate -n 20

# View commit history for a specific file or folder
git log --oneline -- docs/

# Inspect exact changes introduced by a specific commit
git show <commit-hash>

# Search commit messages for a keyword
git log --grep="slack" --oneline

# Search the codebase history for when a string/symbol was added or removed
git log -S "TrainObservation" --oneline

# See who last modified each line of a file
git blame path/to/file.ts
```

---

## 7. Resolving Merge / Rebase Conflicts

```bash
# If a rebase pauses due to a conflict:
# 1. Open the conflicted files and resolve <<<<<<< ======= >>>>>>> markers
# 2. Mark them as resolved:
git add <resolved-file>

# 3. Continue the rebase
git rebase --continue

# Or cancel the rebase and return to how things were before
git rebase --abort
```

---

## 8. Undoing Mistakes Safely

```bash
# Discard unstaged edits in a specific file (destructive to local unsaved edits!)
git restore path/to/file.ts

# Unstage a file without losing your edits
git restore --staged path/to/file.ts

# Undo the last commit locally while keeping all changes staged
git reset --soft HEAD~1

# Safely undo a commit that was ALREADY pushed (creates a new inverse commit)
git revert <commit-hash>

# Recovery lifeline: view recent HEAD positions to recover lost commits/branches
git reflog
```

---

## 9. Tags & Branch Cleanup

```bash
# Create an annotated tag for a hackathon milestone or release
git tag -a v0.1.0-hackathon -m "Initial Fog Mode architecture and docs"
git push origin v0.1.0-hackathon

# Delete a local branch after it has been merged into main
git branch -d feat/ingestion-adapter

# Delete a remote branch after PR merge
git push origin --delete feat/ingestion-adapter

# Clean up stale remote-tracking references
git fetch --prune
```

---

## 10. Safety Rules for TransferIQ

1. **Never commit secrets:** Keep AWS credentials, `.env` files, API keys, and VAPID private keys out of Git (verify with `git status` and `.gitignore`).
2. **Never force-push `main`:** Only use `git push --force-with-lease` on your own unshared feature branches after a rebase.
3. **Verify before pushing:** Run `git status` and `git diff --staged` before every commit so build artifacts or temporary files aren't accidentally included.
