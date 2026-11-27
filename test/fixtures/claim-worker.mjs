import { resolveWorkspace } from "../../dist/config/index.js";
import { Store } from "../../dist/store/index.js";

const store = Store.open(resolveWorkspace());
process.once("message", () => {
  try {
    const claim = store.claimNext({
      worker: process.argv[2],
      caps: { per_company: 3 },
    });
    process.send({ claim });
  } finally {
    store.close();
    process.disconnect();
  }
});
process.send({ ready: true });
