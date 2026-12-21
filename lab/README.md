# Minecraft laboratory

The test suite can run with only Node.js. The optional integration fixtures require an installed Java runtime and a compatible Minecraft Java server JAR. Keep the JAR, Java server files, world saves, and EULA choice under the ignored `state/server/` directory. Obtain the server distribution from the official Minecraft download and accept its terms yourself. No public server connection is needed.

For `lab/workshop-check`, provide `state/server/server.jar`, the server's `versions/` and `libraries/` directories, `eula.txt` containing the accepted EULA setting, and a copy of `lab/server.properties`. Run the server once in its separate directory if extraction is required. The script starts an isolated flat instance and selects test cases with `--only`. The older server-specific experiments remain development fixtures; they are sensitive to protocol and server changes.

```sh
bash lab/workshop-check --only --provisions --route
```

The headless Java GameTest launcher in `lab/house-vanilla` tests placement mechanics without a Minecraft network connection. Its source is separate from the live player and uses synthetic blueprint fixtures. Some experiments require additional configured project data. Never copy a live player's state into the repository to run a test.
