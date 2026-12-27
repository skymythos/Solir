export const limitField =
  /(?:^max(?:[A-Z]\w*)?|^min(?:imum\w*)?|(?:limit|capacity|timeout|deadline|interval|retries|retryCount|attempts|budget|threshold|pagesize|batchsize|ttl|backoff|delay|debounce|throttle|poll|bufferSize|concurrency|duration)(?:ms|seconds|millis|bytes)?)$/iu;
export const wireField =
  /^(?:action|op|method|status|state|phase|event|eventtype|messagetype|protocol)$/iu;
