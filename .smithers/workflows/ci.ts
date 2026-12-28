import { Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { CiJob } from "@smthrs/sandbox"
import { Schema } from "effect"

export default Flow.make("ci", {
  description: "Check the pushed or proposed commit on Smithers.",
  capabilities: ["sandbox:job"],
  modelInvocable: false,
  payload: { run: Schema.String, repo: Schema.String, sha: Schema.String, ref: Schema.String },
  success: Schema.Record(Schema.String, CiJob.Result),
  body: (target) => Node.all({
    "test": CiJob.make("test", { steps: [{"name":"install","run":"CI=true npm ci --no-audit --no-fund"},{"name":"check","run":"CI=true npm run test"}] }).call(target)
  })
})
