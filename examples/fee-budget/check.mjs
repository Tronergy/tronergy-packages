// Runs your payout code on this computer and compares what it buys and sends with fee-budget.json.
//   node check.mjs [--budget fee-budget.json] [--update] -- <your command>
// Exit code 0: nothing changed. 1: something changed. 2: not checked, for any reason.
const notChecked = (error) => {
  console.error(`Fee budget not checked: ${error.message}`)
  process.exit(2)
}
process.on('uncaughtException', notChecked)
process.exitCode = 2

try {
  const { main } = await import('./budget.mjs') // inside the try, because a missing "npm ci" must not look like a changed budget
  process.exitCode = (await main(process.argv.slice(2))) ? 0 : 1
} catch (error) {
  notChecked(error)
}
