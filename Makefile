# Makefile - make test runs every check that needs nothing but bash, git, jq, and Node.

.PHONY: test
test:
	node --test lib/*.test.mjs
	bash lib/release.test.sh
	bash lib/steps.test.sh
	bash lib/clear.test.sh
	bash scripts/no-private.sh
