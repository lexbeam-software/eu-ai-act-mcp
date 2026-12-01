#!/bin/sh
set -eu
expected='Lexbeam Software <info@lexbeam.com>'
for format in '%an <%ae>' '%cn <%ce>'; do
  [ "$(git show -s --format="$format" HEAD)" = "$expected" ] || {
    echo 'Release refused: the source commit needs the approved business author and committer.' >&2
    exit 1
  }
done
if git show -s --format=%B HEAD | grep -iq '^co-authored-by:'; then
  echo 'Release refused: check the source commit trailers.' >&2
  exit 1
fi
echo 'Release commit business identities verified.'
