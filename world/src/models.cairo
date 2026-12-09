use starknet::ContractAddress;

/// How far a player may go on each axis: squares 0 to 15.
pub const BOARD_SIZE: u32 = 16;

/// Where a player stands and how many moves they have made. One row per player; the player is
/// the Kamui account that signed the move, so a session key moving for an account moves that
/// account's piece.
#[derive(Copy, Drop, Serde, Debug)]
#[dojo::model]
pub struct Position {
    #[key]
    pub player: ContractAddress,
    pub x: u32,
    pub y: u32,
    pub moves: u32,
}

#[derive(Serde, Copy, Drop, Introspect, PartialEq, Debug, DojoStore, Default)]
pub enum Direction {
    #[default]
    Left,
    Right,
    Up,
    Down,
}

#[generate_trait]
pub impl PositionImpl of PositionTrait {
    /// The position after one step. A step off the board is not taken.
    fn step(self: Position, direction: Direction) -> Position {
        let mut next = self;
        match direction {
            Direction::Left => { if next.x > 0 {
                next.x -= 1;
            } },
            Direction::Right => { if next.x + 1 < BOARD_SIZE {
                next.x += 1;
            } },
            Direction::Up => { if next.y > 0 {
                next.y -= 1;
            } },
            Direction::Down => { if next.y + 1 < BOARD_SIZE {
                next.y += 1;
            } },
        }
        next.moves += 1;
        next
    }
}

#[cfg(test)]
mod tests {
    use super::{BOARD_SIZE, Direction, Position, PositionTrait};

    fn at(x: u32, y: u32) -> Position {
        Position { player: 0.try_into().unwrap(), x, y, moves: 0 }
    }

    #[test]
    fn steps_inside_the_board() {
        let p = at(3, 3).step(Direction::Right).step(Direction::Down);
        assert(p.x == 4 && p.y == 4 && p.moves == 2, 'wrong step');
    }

    #[test]
    fn stays_at_the_edges() {
        let p = at(0, 0).step(Direction::Left).step(Direction::Up);
        assert(p.x == 0 && p.y == 0 && p.moves == 2, 'left the board');
        let q = at(BOARD_SIZE - 1, BOARD_SIZE - 1).step(Direction::Right).step(Direction::Down);
        assert(q.x == BOARD_SIZE - 1 && q.y == BOARD_SIZE - 1, 'left the board');
    }
}
