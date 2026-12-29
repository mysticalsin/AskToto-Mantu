# Throwaway: the two test files that empty the data folder, side by side, many times.
name=$1; rounds=$2; bad=0; told=0
for i in $(seq 1 "$rounds"); do
  if ! npx vitest run src/main/removed-cloudflare-key.store.test.ts src/main/removed-cloudflare-ai.store.test.ts > round.log 2>&1; then
    bad=$((bad + 1))
    if [ $told -lt 3 ]; then told=$((told + 1)); sed 's/\x1b\[[0-9;]*m//g' round.log | grep -aE "^ FAIL|^(Assertion)?Error" | sort | uniq -c | head -6; fi
  fi
done
echo "ROUNDS $name: $bad of $rounds red"
