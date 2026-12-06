import { Cause, Effect, Exit, Option, Schema } from "effect";

// This entire module and the user's emitted JS execute inside QuickJS.
function invoke(op, args) {
  return Effect.suspend(() => {
    const r = JSON.parse(globalThis.__broker(JSON.stringify({op,args})));
    return r.ok ? Effect.succeed(r.value) : Effect.fail({_tag:"GatewayError",code:r.code});
  });
}
globalThis.gateway = Object.freeze({
  request:(key,method,url,form)=>invoke("request",[key,method,url,form]),
  read:path=>invoke("read",[path]),
  sales:limit=>invoke("sales",[limit])
});
function document(schema) {
  const d=Schema.toJsonSchemaDocument(schema);
  function strict(node){
    if(!node||typeof node!=="object")return;
    if(node.type==="object"&&node.properties&&node.additionalProperties===true)node.additionalProperties=false;
    for(const v of Object.values(node))strict(v);
  }
  const json={...d.schema,...(Object.keys(d.definitions).length?{$defs:d.definitions}:{})};
  strict(json);
  return json;
}
export function describe(program, handlers) {
  return handlers.map(h=>({inputSchema:document(program[h.input]),outputSchema:document(program[h.output]),
    ...(h.errors?{errorSchema:document(program[h.errors])}:{})}));
}
export async function run(program,h,args,keys) {
  let input;
  try {input=Schema.decodeUnknownSync(program[h.input])(args,{onExcessProperty:"error"});}
  catch {return {ok:false,code:"invalid_arguments"};}
  const exit=await Effect.runPromiseExit(Effect.scoped(program[h.symbol](input,keys)));
  if(Exit.isFailure(exit)){
    const failure=Option.getOrUndefined(Cause.findErrorOption(exit.cause));
    if(failure?._tag==="GatewayError")return {ok:false,code:failure.code};
    if(h.errors && Schema.is(program[h.errors])(failure))
      return {ok:false,code:"declared_error",detail:Schema.encodeSync(program[h.errors])(failure)};
    return {ok:false,code:"handler_failed"};
  }
  try{return {ok:true,value:Schema.encodeSync(program[h.output])(exit.value,{onExcessProperty:"error"})};}
  catch{return {ok:false,code:"invalid_output"};}
}
