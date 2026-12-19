/**
 * Reading a script's command line. `takeFlag(args, "out-dir")` answers the
 * value after `--out-dir` and removes both from `args`, so what is left is the
 * positional arguments; undefined when the flag is absent.
 */
export function takeFlag(args, name) {
    const i = args.indexOf(`--${name}`);
    if (i < 0) return undefined;
    return args.splice(i, 2)[1];
}
