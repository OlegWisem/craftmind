// No sockets, login, world save or configuration from Amata. Use only a
// disposable level with the locally installed vanilla GameTest runtime.
import com.mojang.authlib.GameProfile;
import java.io.*;
import java.nio.file.Path;
import java.util.*;
import net.minecraft.SharedConstants;
import net.minecraft.commands.arguments.blocks.BlockStateParser;
import net.minecraft.core.*;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.gametest.framework.GameTestServer;
import net.minecraft.resources.Identifier;
import net.minecraft.server.Bootstrap;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.packs.repository.ServerPacksSource;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.context.UseOnContext;
import net.minecraft.world.level.GameType;
import net.minecraft.world.level.storage.LevelStorageSource;
import net.minecraft.world.phys.*;

public final class HouseWorld {
    private static final InteractionHand HAND = InteractionHand.MAIN_HAND;
    private static final PrintStream OUTPUT = System.out;
    private final ServerLevel level;
    private final Player player;

    HouseWorld(ServerLevel level) {
        this.level = level;
        player = new Player(level, new GameProfile(UUID.randomUUID(), "Builder")) {
            public GameType gameMode() { return GameType.SURVIVAL; }
            public boolean isClientAuthoritative() { return false; }
        };
        if (player.isCreative()) throw new AssertionError("Expected survival");
    }

    private String state(BlockPos p) {
        return BlockStateParser.serialize(level.getBlockState(p)).replace("minecraft:", "");
    }

    private String run(String command) throws Exception {
        Scanner args = new Scanner(command).useLocale(Locale.ROOT);
        String action = args.next();
        BlockPos p = new BlockPos(args.nextInt(), args.nextInt(), args.nextInt());
        if (action.equals("set")) {
            var block = BlockStateParser.parseForBlock(BuiltInRegistries.BLOCK, args.next(), false).blockState();
            level.setBlock(p, block, args.hasNextInt() ? args.nextInt() : 3);
            return state(p);
        }
        if (action.equals("get")) return state(p);
        if (action.equals("settle")) {
            var current = level.getBlockState(p);
            var actual = net.minecraft.world.level.block.Block.updateFromNeighbourShapes(current, level, p);
            if (!actual.canSurvive(level,p)) return "unsupported";
            return BlockStateParser.serialize(actual).replace("minecraft:", "");
        }
        if (action.equals("dump")) {
            BlockPos end = new BlockPos(args.nextInt(), args.nextInt(), args.nextInt());
            var result = new StringBuilder();
            for (var point : BlockPos.betweenClosed(p, end)) {
                if (level.getBlockState(point).isAir()) continue;
                result.append(point.getX()).append(',').append(point.getY()).append(',')
                    .append(point.getZ()).append(':').append(state(point)).append(" ");
            }
            return result.toString();
        }
        if (!action.equals("use")) throw new IllegalArgumentException(action);
        Direction side = Direction.valueOf(args.next());
        String name = args.next();
        var item = name.equals("empty") ? ItemStack.EMPTY :
            new ItemStack(BuiltInRegistries.ITEM.getValue(Identifier.parse(name)));
        if (!name.equals("empty") && item.isEmpty()) throw new IllegalArgumentException(name);
        player.setItemInHand(HAND, item);
        player.setPos(args.nextDouble(), args.nextDouble(), args.nextDouble());
        player.setYRot(args.nextFloat());
        player.setYHeadRot(player.getYRot());
        player.setXRot(args.nextFloat());
        player.setShiftKeyDown(args.nextBoolean());
        var hit = new BlockHitResult(new Vec3(p.getX()+args.nextDouble(), p.getY()+args.nextDouble(),
            p.getZ()+args.nextDouble()), side, p, false);
        if (player.getEyePosition().distanceTo(hit.getLocation()) > 4.5)
            throw new IllegalArgumentException("out of reach");
        var target = level.getBlockState(p);
        var result = item.isEmpty() ? target.useWithoutItem(level, player, hit) :
            !player.isShiftKeyDown() && target.is(net.minecraft.world.level.block.Blocks.FLOWER_POT) ?
                target.useItemOn(item, level, player, HAND, hit) : item.useOn(new UseOnContext(player, HAND, hit));
        return item.getCount() + " " + state(p) + " " + state(p.relative(side)) + " " + result.consumesAction();
    }

    public static void main(String[] args) {
        int status = 0;
        try {
            SharedConstants.tryDetectVersion();
            Bootstrap.bootStrap();
            var storage = LevelStorageSource.createDefault(Path.of(".")).validateAndCreateAccess("test");
            var packs = ServerPacksSource.createPackRepository(storage);
            try (var server = GameTestServer.create(Thread.currentThread(), storage, packs,
                    Optional.empty(), false, 1)) {
                var init = GameTestServer.class.getDeclaredMethod("initServer");
                init.setAccessible(true);
                init.invoke(server);
                var world = new HouseWorld(server.overworld());
                var input = new BufferedReader(new InputStreamReader(System.in));
                OUTPUT.println(">>READY");
                String line;
                while ((line = input.readLine()) != null) {
                    try {
                        OUTPUT.println(">>" + world.run(line));
                    } catch (Exception e) {
                        OUTPUT.println(">>ERROR " + e);
                    }
                }
            }
        } catch (Throwable t) {
            t.printStackTrace();
            status = 1;
        }
        System.exit(status);
    }
}
