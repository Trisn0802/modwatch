import * as amp from "./drivers/amp.js";
import * as pterodactyl from "./drivers/pterodactyl.js";
import * as sftp from "./drivers/sftp.js";

function sftpFiles(client, connection) {
  return {
    listDir: (dir) => sftp.listDir(client, connection, dir),
    read: (file) => sftp.readRemote(client, connection, file),
    write: (file, localPath) => sftp.writeRemote(client, connection, file, localPath),
    copy: (from, to) => sftp.copyRemote(client, connection, from, to),
    rename: (from, to) => sftp.renameRemote(client, connection, from, to),
    move: (from, to) => sftp.moveRemote(client, connection, from, to),
    remove: (file) => sftp.removeRemote(client, connection, file),
    removeTree: (file) => sftp.removeTree(client, connection, file),
    exists: (file) => sftp.existsRemote(client, connection, file),
    hash: (file) => sftp.hashRemote(client, connection, file),
    mkdir: (dir) => sftp.mkdirRemote(client, connection, dir),
  };
}

function panelFiles(connection, serverId) {
  return {
    listDir: (dir) => pterodactyl.listDir(connection, serverId, dir),
    read: (file) => pterodactyl.readFile(connection, serverId, file),
    write: (file, localPath) => pterodactyl.writeFile(connection, serverId, file, localPath),
    copy: (from, to) => pterodactyl.copyFile(connection, serverId, from, to),
    rename: (from, to) => pterodactyl.renameFile(connection, serverId, from, to),
    move: (from, to) => pterodactyl.moveFile(connection, serverId, from, to),
    remove: (file) => pterodactyl.removeFile(connection, serverId, file),
    removeTree: (file) => pterodactyl.removeTree(connection, serverId, file),
    exists: (file) => pterodactyl.existsFile(connection, serverId, file),
    hash: (file) => pterodactyl.hashFile(connection, serverId, file),
    mkdir: (dir) => pterodactyl.mkdir(connection, serverId, dir),
  };
}

export async function pterodactylSftpConnection(connection, serverId) {
  const [info, account] = await Promise.all([
    pterodactyl.serverInfo(connection, serverId),
    pterodactyl.accountInfo(connection),
  ]);
  const host = String(connection.config?.sftpHost || info.sftp_details?.ip || "").trim();
  const port = Number(connection.config?.sftpPort) || Number(info.sftp_details?.port) || 2022;
  const identifier = String(info.identifier || info.server_identifier || "").trim();
  const username = String(connection.config?.sftpUsername || "").trim()
    || (account.username && identifier ? `${account.username}.${identifier}` : "");
  if (!host || !username) {
    throw new Error("The panel did not return SFTP details for this server. Fill the SFTP host and username override.");
  }
  const pass = connection.secret?.password || "";
  return {
    ...connection,
    config: { ...connection.config, host, port, username, basePath: "" },
    secret: { password: pass },
  };
}

export async function createRemote(connection, target) {
  if (!connection) throw new Error("The sync connection was not found.");
  if (connection.driver === "pterodactyl") {
    const serverId = String(target.remote_ref || "").trim();
    if (!serverId) throw new Error("This target has no Pterodactyl server UUID.");
    const sftpReady = Boolean(connection.secret?.password);
    let files;
    let close = async () => {};
    if (sftpReady) {
      const sftpConnection = await pterodactylSftpConnection(connection, serverId);
      const { client } = await sftp.connect(sftpConnection);
      files = sftpFiles(client, sftpConnection);
      close = () => sftp.close(client);
    } else {
      files = panelFiles(connection, serverId);
    }
    return {
      kind: "pterodactyl",
      sftp: sftpReady,
      stopTimeoutMs: 360_000,
      power: {
        configured: pterodactyl.pterodactylConfigured(connection) && Boolean(serverId),
        status: () => pterodactyl.status(connection, serverId),
        start: () => pterodactyl.start(connection, serverId),
        stop: () => pterodactyl.stop(connection, serverId),
        isStarted: (state) => state.state === "running",
        isStopped: (state) => state.state === "offline",
      },
      players: () => pterodactyl.players(connection, serverId),
      files,
      close,
    };
  }

  if (connection.driver !== "sftp") {
    throw new Error(`The ${connection.driver} driver is not available in this build.`);
  }
  const { client, fingerprint } = await sftp.connect(connection);
  return {
    kind: "sftp",
    fingerprint,
    stopTimeoutMs: 180_000,
    power: {
      configured: amp.ampConfigured(connection),
      status: () => amp.appStatus(connection),
      start: () => amp.appStart(connection),
      stop: () => amp.appStop(connection),
      isStarted: (state) => Boolean(state.gameListening) || Number(state.state) === 20,
      isStopped: (state) => Number(state.state) === 0 && !state.gameListening,
    },
    players: async () => Number((await amp.appStatus(connection)).players || 0),
    files: sftpFiles(client, connection),
    close: () => sftp.close(client),
  };
}
