import { afterEach, describe, expect, test } from "bun:test";
import {
  beginRender,
  commitRender,
  flushEffects,
  flushUnmountCleanups,
  setRenderScheduler,
  useEffect,
  useState,
} from "../runtime/hooks";
import { resetComponentInstances } from "../runtime/component";
import { render } from "../runtime/renderer";
import { resetHostRefs } from "../runtime/refs";
import { ErrorBoundary } from "../runtime/components/ErrorBoundary";
import { Suspense } from "../runtime/components/Suspense";
import type { HollowChild } from "../runtime/jsx-runtime";

setRenderScheduler(() => {});

afterEach(() => {
  resetComponentInstances();
  try { flushEffects(); } catch { /* cleanups from the previous test must not mask its result */ }
  resetHostRefs();
  setRenderScheduler(() => {});
});

function mount(element: HollowChild) {
  beginRender();
  const tree = render(element);
  commitRender();
  return tree;
}

describe("effect cleanup guarantees", () => {
  test("cleans up on dependency changes, uses the latest render, and unmounts once", () => {
    const log: string[] = [];
    let setDep: (value: number) => void = () => {};
    let setShow: (value: boolean) => void = () => {};

    function Leaf({ dep }: { dep: number }) {
      useEffect(() => {
        log.push("effect:" + dep);
        return () => log.push("cleanup:" + dep);
      }, [dep]);
      return <p>{String(dep)}</p>;
    }

    function App() {
      const [dep, updateDep] = useState(1);
      const [show, updateShow] = useState(true);
      setDep = updateDep;
      setShow = updateShow;
      return <column>{show ? <Leaf dep={dep} /> : null}</column>;
    }

    mount(<App />);
    expect(log).toEqual(["effect:1"]);

    // Same dependencies: no cleanup and no rerun.
    mount(<App />);
    expect(log).toEqual(["effect:1"]);

    // Two renders before a commit: only the latest deps run, after one cleanup.
    setDep(2);
    beginRender();
    render(<App />);
    setDep(3);
    beginRender();
    render(<App />);
    commitRender();
    expect(log).toEqual(["effect:1", "cleanup:1", "effect:3"]);

    // Unmount cleans up the final run exactly once, even across extra flushes.
    setShow(false);
    mount(<App />);
    expect(log).toEqual(["effect:1", "cleanup:1", "effect:3", "cleanup:3"]);
    flushEffects();
    expect(log).toEqual(["effect:1", "cleanup:1", "effect:3", "cleanup:3"]);
  });

  test("cleans up only the committed effect when a re-render throws inside an ErrorBoundary", () => {
    const log: string[] = [];
    let explode = false;
    let dep = 1;
    let resetBoundary: (() => void) | undefined;

    function Leaf({ dep }: { dep: number }) {
      useEffect(() => {
        log.push("effect:" + dep);
        return () => log.push("cleanup:" + dep);
      }, [dep]);
      if (explode) throw new Error("leaf failed");
      return <p>{"leaf:" + dep}</p>;
    }

    const app = () => (
      <ErrorBoundary
        fallback={(error, reset) => {
          resetBoundary = reset;
          return <p>{"fallback:" + (error as Error).message}</p>;
        }}
      >
        <Leaf dep={dep} />
      </ErrorBoundary>
    );

    let tree = mount(app());
    expect(JSON.stringify(tree)).toContain("leaf:1");
    expect(log).toEqual(["effect:1"]);

    // Dependencies change and the render throws in the same pass: the previous
    // cleanup runs, but the new effect from the failed render never does.
    dep = 2;
    explode = true;
    tree = mount(app());
    expect(JSON.stringify(tree)).toContain("fallback:leaf failed");
    expect(log).toEqual(["effect:1", "cleanup:1"]);
    flushEffects();
    expect(log).toEqual(["effect:1", "cleanup:1"]);

    // Reset after fixing the cause mounts the subtree fresh once.
    explode = false;
    resetBoundary!();
    tree = mount(app());
    expect(JSON.stringify(tree)).toContain("leaf:2");
    expect(log).toEqual(["effect:1", "cleanup:1", "effect:2"]);
  });

  test("a failed ErrorBoundary pass cleans up committed effects of healthy siblings and drops their queued effects", () => {
    const log: string[] = [];
    let explode = false;
    let dep = 1;

    function Healthy({ dep }: { dep: number }) {
      useEffect(() => {
        log.push("healthy effect:" + dep);
        return () => log.push("healthy cleanup:" + dep);
      }, [dep]);
      return <p>healthy</p>;
    }

    function Fragile() {
      useEffect(() => {
        log.push("fragile effect");
        return () => log.push("fragile cleanup");
      }, []);
      if (explode) throw new Error("fragile failed");
      return <p>fragile</p>;
    }

    const app = () => (
      <column>
        <p>shell</p>
        <ErrorBoundary fallback={<p>recovered</p>}>
          <Healthy dep={dep} />
          <Fragile />
        </ErrorBoundary>
      </column>
    );

    let tree = mount(app());
    expect(log).toEqual(["healthy effect:1", "fragile effect"]);

    dep = 2;
    explode = true;
    tree = mount(app());
    const text = JSON.stringify(tree);
    expect(text).toContain("recovered");
    expect(text).toContain("shell");
    expect(text).not.toContain("healthy");
    // Healthy's queued effect:2 is dropped; both committed effects are cleaned up.
    expect(log).toEqual([
      "healthy effect:1",
      "fragile effect",
      "healthy cleanup:1",
      "fragile cleanup",
    ]);

    // Extra flushes and parent re-renders do not run the dropped effect or repeat cleanups.
    flushEffects();
    tree = mount(app());
    expect(JSON.stringify(tree)).toContain("recovered");
    expect(log).toEqual([
      "healthy effect:1",
      "fragile effect",
      "healthy cleanup:1",
      "fragile cleanup",
    ]);
  });

  test("a throwing cleanup or effect does not skip the remaining cleanups and effects", () => {
    const log: string[] = [];
    let showB = true;
    let dep = 1;
    let fail = false;

    function A({ dep }: { dep: number }) {
      useEffect(() => {
        log.push("A effect:" + dep);
        return () => {
          log.push("A cleanup:" + dep);
          if (fail) throw new Error("A cleanup failed");
        };
      }, [dep]);
      return <p>A</p>;
    }

    function B() {
      useEffect(() => {
        log.push("B effect");
        return () => {
          log.push("B cleanup");
          if (fail) throw new Error("B cleanup failed");
        };
      }, []);
      return <p>B</p>;
    }

    function C({ dep }: { dep: number }) {
      useEffect(() => {
        log.push("C effect:" + dep);
        if (fail) throw new Error("C effect failed");
      }, [dep]);
      return <p>C</p>;
    }

    const app = () => (
      <column>
        <A dep={dep} />
        {showB ? <B /> : null}
        <C dep={dep} />
      </column>
    );

    mount(app());
    expect(log).toEqual(["A effect:1", "B effect", "C effect:1"]);

    // Unmount B and change A/C deps in the same commit. B's unmount cleanup is
    // first to throw; A's dependency cleanup and its new effect, and C's new
    // effect (which throws), must all still run.
    showB = false;
    dep = 2;
    fail = true;
    beginRender();
    render(app());
    expect(() => commitRender()).toThrow("B cleanup failed");
    expect(log).toEqual([
      "A effect:1",
      "B effect",
      "C effect:1",
      "B cleanup",
      "A cleanup:1",
      "A effect:2",
      "C effect:2",
    ]);

    // Failed runs are recorded: another flush without a render is quiet.
    expect(() => flushEffects()).not.toThrow();
    expect(log).toHaveLength(7);

    // Final unmount still cleans up the successful A effect even though its
    // previous cleanup threw earlier.
    fail = false;
    resetComponentInstances();
    expect(() => flushEffects()).not.toThrow();
    expect(log.at(-1)).toBe("A cleanup:2");
  });

  test("a render that throws outside a boundary discards its queued effects and cleans up removed instances", () => {
    const log: string[] = [];
    let explode = false;
    let depBefore = 1;
    let depAfter = 1;

    function Before({ dep }: { dep: number }) {
      useEffect(() => {
        log.push("before effect:" + dep);
        return () => log.push("before cleanup:" + dep);
      }, [dep]);
      return <p>before</p>;
    }

    function Broken() {
      useEffect(() => {
        log.push("broken effect");
        return () => log.push("broken cleanup");
      }, []);
      if (explode) throw new Error("render exploded");
      return <p>broken</p>;
    }

    function After({ dep }: { dep: number }) {
      useEffect(() => {
        log.push("after effect:" + dep);
        return () => log.push("after cleanup:" + dep);
      }, [dep]);
      return <p>after</p>;
    }

    const app = () => (
      <column>
        <Before dep={depBefore} />
        <Broken />
        <After dep={depAfter} />
      </column>
    );

    mount(app());
    expect(log).toEqual(["before effect:1", "broken effect", "after effect:1"]);

    // Before queues a new effect, Broken throws, and After (after the throw
    // point) is unmounted by the failed pass.
    explode = true;
    depBefore = 2;
    depAfter = 2;
    beginRender();
    expect(() => render(app())).toThrow("render exploded");

    // Unmount cleanups from the failed pass run without waiting for a commit;
    // no pending effect from the failed pass runs.
    flushUnmountCleanups();
    expect(log).toEqual(["before effect:1", "broken effect", "after effect:1", "after cleanup:1"]);
    flushEffects();
    expect(log).toEqual(["before effect:1", "broken effect", "after effect:1", "after cleanup:1"]);

    // Recover with Before's deps reverted: the failed [2] pass never moved its
    // dependency baseline, so effect:1 stays active without a rerun.
    explode = false;
    depBefore = 1;
    depAfter = 2;
    mount(app());
    expect(log).toEqual([
      "before effect:1",
      "broken effect",
      "after effect:1",
      "after cleanup:1",
      "after effect:2",
    ]);

    // A later successful dep change cleans up the committed run and reruns once.
    depBefore = 2;
    mount(app());
    expect(log).toEqual([
      "before effect:1",
      "broken effect",
      "after effect:1",
      "after cleanup:1",
      "after effect:2",
      "before cleanup:1",
      "before effect:2",
    ]);
  });

  test("Suspense never runs effects queued by children rendered before a sibling suspends", () => {
    const log: string[] = [];
    const never = new Promise<void>(() => {});

    function Healthy() {
      useEffect(() => {
        log.push("healthy effect");
        return () => log.push("healthy cleanup");
      }, []);
      return <p>healthy</p>;
    }

    function Pending() {
      useEffect(() => {
        log.push("pending effect");
        return () => log.push("pending cleanup");
      }, []);
      throw never;
    }

    const tree = mount(
      <Suspense fallback={<p>loading</p>}>
        <Healthy />
        <Pending />
      </Suspense>,
    );
    expect(JSON.stringify(tree)).toContain("loading");
    expect(JSON.stringify(tree)).not.toContain("healthy");
    flushEffects();
    expect(log).toEqual([]);
  });

  test("Suspense cleans up a suspended subtree's committed effects before showing the fallback", async () => {
    const log: string[] = [];
    let resolveLoad: () => void = () => {};
    const load = new Promise<void>((resolve) => {
      resolveLoad = resolve;
    });
    let suspend = false;

    function Healthy() {
      useEffect(() => {
        log.push("healthy effect");
        return () => log.push("healthy cleanup");
      }, []);
      return <p>healthy</p>;
    }

    function MaybeSuspend() {
      useEffect(() => {
        log.push("suspend effect");
        return () => log.push("suspend cleanup");
      }, []);
      if (suspend) throw load;
      return <p>content</p>;
    }

    const app = () => (
      <Suspense fallback={<p>loading</p>}>
        <Healthy />
        <MaybeSuspend />
      </Suspense>
    );

    let tree = mount(app());
    expect(JSON.stringify(tree)).toContain("content");
    expect(log).toEqual(["healthy effect", "suspend effect"]);

    // Re-render and suspend: the previously committed subtree is unmounted and
    // its effects are cleaned up before the fallback commits.
    suspend = true;
    tree = mount(app());
    expect(JSON.stringify(tree)).toContain("loading");
    expect(log).toEqual([
      "healthy effect",
      "suspend effect",
      "healthy cleanup",
      "suspend cleanup",
    ]);

    // Resolving the promise lets the subtree mount fresh on the next render.
    suspend = false;
    resolveLoad();
    await load;
    await Promise.resolve();
    tree = mount(app());
    expect(JSON.stringify(tree)).toContain("content");
    expect(log).toEqual([
      "healthy effect",
      "suspend effect",
      "healthy cleanup",
      "suspend cleanup",
      "healthy effect",
      "suspend effect",
    ]);
  });
});
